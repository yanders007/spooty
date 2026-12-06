import { Injectable, Logger } from '@nestjs/common';
import { TrackEntity } from '../track/track.entity';
import { EnvironmentEnum } from '../environmentEnum';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import * as ffmpeg from 'fluent-ffmpeg';
import * as yts from 'yt-search';
import * as ytdl from '@distube/ytdl-core';
import { Readable } from 'stream';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);
const META_DATA_TITLE = '-metadata';

enum StreamStates {
  Finish = 'finish',
  Error = 'error',
}

@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);
  private agent: any = undefined;
  private cookiesFilePath?: string;

  constructor(private readonly configService: ConfigService) {
    this.initAgent();
  }

  private initAgent(): void {
    try {
      let rawCookies = process.env.YOUTUBE_COOKIES || process.env.YOUTUBE_COOKIES_BASE64;
      const customCookiesPath = process.env.COOKIES_PATH;
      const defaultCookiesPath = path.resolve(process.cwd(), 'cookies.txt');
      const tempCookiesPath = path.resolve('/tmp', 'youtube_cookies.txt');

      if (!rawCookies && customCookiesPath && fs.existsSync(customCookiesPath)) {
        rawCookies = fs.readFileSync(customCookiesPath, 'utf8');
      } else if (!rawCookies && fs.existsSync(defaultCookiesPath)) {
        rawCookies = fs.readFileSync(defaultCookiesPath, 'utf8');
      }

      if (!rawCookies) {
        this.logger.log('No YouTube cookies provided. Proceeding with anonymous mode.');
        return;
      }

      // Check if base64 encoded
      let content = rawCookies.trim();
      if (content.startsWith('base64:')) {
        content = Buffer.from(content.slice(7), 'base64').toString('utf8');
      } else if (
        !content.includes('\n') &&
        !content.includes('\t') &&
        content.length > 50 &&
        /^[A-Za-z0-9+/=]+$/.test(content)
      ) {
        try {
          content = Buffer.from(content, 'base64').toString('utf8');
        } catch {}
      }

      let parsedCookieArray: any[] = [];
      let netscapeContent = '';

      // Check if JSON or Netscape format
      if (content.startsWith('[') && content.endsWith(']')) {
        try {
          parsedCookieArray = JSON.parse(content);
          netscapeContent = this.jsonToNetscape(parsedCookieArray);
        } catch {
          this.logger.warn('Failed to parse cookies as JSON');
        }
      } else {
        // Assume Netscape HTTP Cookie File format
        netscapeContent = content;
        parsedCookieArray = this.parseNetscape(content);
      }

      // Save cookies file for yt-dlp
      const targetPath =
        process.platform === 'win32'
          ? defaultCookiesPath
          : (fs.existsSync('/tmp') ? tempCookiesPath : defaultCookiesPath);

      try {
        fs.writeFileSync(targetPath, netscapeContent, 'utf8');
        this.cookiesFilePath = targetPath;
        this.logger.log(
          `YouTube cookies written to ${targetPath} for yt-dlp (${parsedCookieArray.length} cookies found)`,
        );
      } catch (writeErr: any) {
        this.logger.warn(`Could not write cookies file: ${writeErr?.message}`);
      }

      // Also initialize agent for ytdl-core fallback
      if (parsedCookieArray.length > 0) {
        try {
          this.agent = ytdl.createAgent(parsedCookieArray);
          this.logger.log('YouTube cookies agent initialized for ytdl-core');
        } catch (agentErr: any) {
          this.logger.warn(`Could not create ytdl-core agent: ${agentErr?.message}`);
        }
      }
    } catch (e: any) {
      this.logger.warn(`Failed to initialize YouTube cookies: ${e?.message || e}`);
    }
  }

  private parseNetscape(content: string): any[] {
    const cookies: any[] = [];
    const lines = content.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const parts = trimmed.split('\t');
      if (parts.length >= 7) {
        cookies.push({
          domain: parts[0],
          path: parts[2],
          secure: parts[3].toUpperCase() === 'TRUE',
          expires: parts[4] ? Number(parts[4]) : undefined,
          name: parts[5],
          value: parts[6],
        });
      }
    }
    return cookies;
  }

  private jsonToNetscape(cookies: any[]): string {
    let output = '# Netscape HTTP Cookie File\n';
    for (const c of cookies) {
      const domain = c.domain || '.youtube.com';
      const flag = domain.startsWith('.') ? 'TRUE' : 'FALSE';
      const path = c.path || '/';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expiration =
        c.expires || c.expirationDate || Math.floor(Date.now() / 1000) + 86400 * 365;
      const name = c.name;
      const value = c.value;
      if (name && value) {
        output += `${domain}\t${flag}\t${path}\t${secure}\t${Math.floor(expiration)}\t${name}\t${value}\n`;
      }
    }
    return output;
  }

  async findOnYoutubeOne(artist: string, name: string): Promise<string> {
    const query = `${artist} - ${name}`;
    this.logger.debug(`Searching "${query}" on YT`);
    const searchResult = await yts(query);
    const video = searchResult?.videos?.[0];
    if (!video || !video.url) {
      throw new Error(`No YouTube video found for "${query}"`);
    }
    this.logger.debug(`Found "${query}" -> ${video.url}`);
    return video.url;
  }

  async downloadAndFormat(track: TrackEntity, folderName: string): Promise<void> {
    this.logger.debug(
      `Downloading ${track.artist} - ${track.name} (${track.youtubeUrl})`,
    );

    // Try yt-dlp first (bypasses YouTube bot detection on cloud/datacenter IPs)
    const ytDlpSuccess = await this.tryYtDlpDownload(track, folderName);
    if (ytDlpSuccess) {
      this.logger.debug(`Successfully downloaded ${track.name} via yt-dlp`);
      return;
    }

    // Fallback to ytdl-core + ffmpeg
    this.logger.debug(`Falling back to ytdl-core for ${track.name}`);
    return this.downloadWithYtdlCore(track, folderName);
  }

  private async tryYtDlpDownload(track: TrackEntity, folderName: string): Promise<boolean> {
    const folderNoExt = folderName.replace(/\.[^/.]+$/, '');
    const format = this.configService.get<string>(EnvironmentEnum.FORMAT) || 'mp3';
    const cookiesArg =
      this.cookiesFilePath && fs.existsSync(this.cookiesFilePath)
        ? `--cookies "${this.cookiesFilePath}"`
        : '';

    // Try multiple player clients sequentially to maximize success rate
    const clientStrategies = [
      'youtube:player_client=mweb,ios',
      'youtube:player_client=tv_embedded,web',
      'youtube:player_client=android,web',
    ];

    for (const client of clientStrategies) {
      try {
        const cmd =
          `yt-dlp -x --audio-format ${format} --audio-quality 0 ` +
          `--extractor-args "${client}" ` +
          `--no-playlist --no-warnings --no-check-certificates ` +
          `--user-agent "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" ` +
          `${cookiesArg} ` +
          `-o "${folderNoExt}.%(ext)s" "${track.youtubeUrl}"`;

        await execPromise(cmd, { timeout: 180000 });
        if (fs.existsSync(folderName)) {
          return true;
        }
      } catch (e: any) {
        const errMsg = e?.stderr || e?.message || String(e);
        this.logger.warn(`yt-dlp strategy [${client}] failed: ${errMsg}`);
      }
    }
    return false;
  }

  private downloadWithYtdlCore(track: TrackEntity, folderName: string): Promise<void> {
    return new Promise((res, reject) => {
      let isSettled = false;
      const cleanupAndReject = (err: any) => {
        if (isSettled) return;
        isSettled = true;
        if (fs.existsSync(folderName)) {
          try {
            fs.unlinkSync(folderName);
          } catch {}
        }
        reject(err);
      };

      const outStream = fs.createWriteStream(folderName);
      outStream.on(StreamStates.Finish, () => {
        if (!isSettled) {
          isSettled = true;
          this.logger.debug(
            `Downloaded ${track.artist} - ${track.name} to ${folderName}`,
          );
          res();
        }
      });
      outStream.on(StreamStates.Error, (err) => cleanupAndReject(err));

      const audioStream = this.getYoutubeAudio(track.youtubeUrl, (err) =>
        cleanupAndReject(err),
      );

      ffmpeg(audioStream)
        .outputOptions(...this.getFfmpegOptions(track.name, track.artist))
        .format(this.configService.get<string>(EnvironmentEnum.FORMAT))
        .on(StreamStates.Error, (err) => cleanupAndReject(err))
        .pipe(outStream);
    });
  }

  private getFfmpegOptions(name: string, artist: string): string[] {
    return [
      META_DATA_TITLE,
      `title=${name}`,
      META_DATA_TITLE,
      `artist=${artist}`,
    ];
  }

  private getYoutubeAudio(
    youtubeUrl: string,
    reject: (reason: any) => void,
  ): Readable {
    const downloadOptions: ytdl.downloadOptions = {
      quality: 'highestaudio',
      filter: 'audioonly',
      highWaterMark: 1 << 25,
      requestOptions: {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      ...(this.agent ? { agent: this.agent } : {}),
    };
    return ytdl(youtubeUrl, downloadOptions).on(StreamStates.Error, (err) =>
      reject(err),
    );
  }
}
