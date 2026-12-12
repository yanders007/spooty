import { Injectable, Logger } from '@nestjs/common';
import { TrackEntity } from '../track/track.entity';
import { EnvironmentEnum, parsePositiveInt } from '../environmentEnum';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import * as ffmpeg from 'fluent-ffmpeg';
import * as yts from 'yt-search';
import * as ytdl from '@distube/ytdl-core';
import { Readable } from 'stream';
import { execFile } from 'child_process';
import { UtilsService } from './utils.service';

const META_DATA_TITLE = '-metadata';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

enum StreamStates {
  Finish = 'finish',
  Error = 'error',
}

/** Découpe YT_DLP_EXTRA_ARGS en arguments argv (respecte les quotes simples/doubles). */
export function splitArgs(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    args.push(match[1] ?? match[2] ?? match[3]);
  }
  return args;
}

function normalizeText(text: string): string {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .split('')
    .map((ch) => ch.replace(/[\u0300-\u036f]/g, ''))
    .join('')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface RunResult {
  stdout: string;
  stderr: string;
}

@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);
  private agent: any = undefined;
  private cookiesFilePath?: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly utilsService: UtilsService,
  ) {
    this.initAgent();
  }

  private initAgent(): void {
    try {
      let rawCookies =
        process.env.YOUTUBE_COOKIES || process.env.YOUTUBE_COOKIES_BASE64;
      const customCookiesPath = process.env.COOKIES_PATH;
      const defaultCookiesPath = path.resolve(process.cwd(), 'cookies.txt');
      const tempCookiesPath = path.resolve('/tmp', 'youtube_cookies.txt');

      if (
        !rawCookies &&
        customCookiesPath &&
        fs.existsSync(customCookiesPath)
      ) {
        rawCookies = fs.readFileSync(customCookiesPath, 'utf8');
      } else if (!rawCookies && fs.existsSync(defaultCookiesPath)) {
        rawCookies = fs.readFileSync(defaultCookiesPath, 'utf8');
      }

      if (!rawCookies) {
        this.logger.log(
          'No YouTube cookies provided. Proceeding with anonymous mode.',
        );
        return;
      }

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

      if (content.startsWith('[') && content.endsWith(']')) {
        try {
          parsedCookieArray = JSON.parse(content);
          netscapeContent = this.jsonToNetscape(parsedCookieArray);
        } catch {
          this.logger.warn('Failed to parse cookies as JSON');
        }
      } else {
        netscapeContent = content;
        parsedCookieArray = this.parseNetscape(content);
      }

      const targetPath =
        process.platform === 'win32'
          ? defaultCookiesPath
          : fs.existsSync('/tmp')
            ? tempCookiesPath
            : defaultCookiesPath;

      try {
        fs.writeFileSync(targetPath, netscapeContent, 'utf8');
        this.cookiesFilePath = targetPath;
        this.logger.log(
          `YouTube cookies written to ${targetPath} for yt-dlp (${parsedCookieArray.length} cookies found)`,
        );
      } catch (writeErr: any) {
        this.logger.warn(`Could not write cookies file: ${writeErr?.message}`);
      }

      if (parsedCookieArray.length > 0) {
        try {
          this.agent = ytdl.createAgent(parsedCookieArray);
          this.logger.log('YouTube cookies agent initialized for ytdl-core');
        } catch (agentErr: any) {
          this.logger.warn(
            `Could not create ytdl-core agent: ${agentErr?.message}`,
          );
        }
      }
    } catch (e: any) {
      this.logger.warn(
        `Failed to initialize YouTube cookies: ${e?.message || e}`,
      );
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
      const cookiePath = c.path || '/';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expiration =
        c.expires ||
        c.expirationDate ||
        Math.floor(Date.now() / 1000) + 86400 * 365;
      const name = c.name;
      const value = c.value;
      if (name && value) {
        output += `${domain}\t${flag}\t${cookiePath}\t${secure}\t${Math.floor(expiration)}\t${name}\t${value}\n`;
      }
    }
    return output;
  }

  /**
   * Recherche YouTube avec scoring : ne prend plus aveuglément videos[0]
   * (karaokés, covers, boucles de 10 h...). Bonus titre/artiste/durée,
   * pénalités sur les variantes indésirables.
   */
  async findOnYoutubeOne(
    artist: string,
    name: string,
    durationMs?: number,
  ): Promise<string> {
    const query = `${artist} - ${name}`;
    this.logger.debug(`Searching "${query}" on YT`);
    const timeoutMs = parsePositiveInt(
      this.configService.get<string>(EnvironmentEnum.SEARCH_TIMEOUT_MS) ??
        process.env[EnvironmentEnum.SEARCH_TIMEOUT_MS],
      30_000,
    );
    const searchResult: any = await Promise.race([
      yts(query),
      new Promise((_, reject) =>
        setTimeout(
          () =>
            reject(new Error(`YouTube search timed out after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
    const videos: any[] = (searchResult?.videos ?? []).slice(0, 10);
    if (!videos.length) {
      throw new Error(`No YouTube video found for "${query}"`);
    }

    const normName = normalizeText(name);
    const normArtist = normalizeText(artist);
    const nameTokens = normName.split(' ').filter(Boolean);
    const penalizedWords: Array<[RegExp, number]> = [
      [/\bkaraoke\b/, -60],
      [/\binstrumental\b/, -50],
      [/\b(cover| acoustic version)\b/, -40],
      [/\blive\b/, -25],
      [/\b(10 hours|loop)\b/, -80],
      [/\b(sped up|nightcore|slowed)\b/, -30],
    ];

    let best: any;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const video of videos) {
      const title = normalizeText(video.title ?? '');
      const author = normalizeText(video.author?.name ?? '');
      let score = 0;
      if (normName && title.includes(normName)) score += 40;
      if (
        normArtist &&
        (title.includes(normArtist) || author.includes(normArtist))
      ) {
        score += 30;
      }
      for (const token of nameTokens) {
        if (token.length > 2 && title.includes(token)) score += 5;
      }
      const haystack = ` ${title} `;
      for (const [pattern, penalty] of penalizedWords) {
        if (pattern.test(haystack) && !pattern.test(normalizeText(name))) {
          score += penalty;
        }
      }
      if (/\bvevo\b/.test(author) || author.includes('topic')) score += 15;
      const seconds = Number(video.seconds ?? 0);
      if (durationMs && seconds > 0) {
        const diffRatio = Math.abs(seconds * 1000 - durationMs) / durationMs;
        score -= Math.min(50, diffRatio * 40);
        if (seconds > 480 && durationMs < 10 * 60_000) score -= 60;
      }
      if (score > bestScore) {
        bestScore = score;
        best = video;
      }
    }

    if (!best?.url) {
      throw new Error(`No usable YouTube video found for "${query}"`);
    }
    this.logger.debug(
      `Found "${query}" -> ${best.url} (score ${Math.round(bestScore)}, "${best.title}")`,
    );
    return best.url;
  }

  async downloadAndFormat(
    track: TrackEntity,
    folderName: string,
  ): Promise<void> {
    this.logger.debug(
      `Downloading ${track.artist} - ${track.name} (${track.youtubeUrl})`,
    );
    const dir = path.dirname(folderName);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(folderName) && fs.statSync(folderName).size > 0) {
      this.logger.debug(
        `File already exists, skipping download: ${folderName}`,
      );
      return;
    }

    const ytDlpSuccess = await this.tryYtDlpDownload(track, folderName);
    if (ytDlpSuccess) {
      this.logger.debug(`Successfully downloaded ${track.name} via yt-dlp`);
      return;
    }

    this.logger.debug(`Falling back to ytdl-core for ${track.name}`);
    return this.downloadWithYtdlCore(track, folderName);
  }

  private runYtDlp(args: string[], timeoutMs: number): Promise<RunResult> {
    const bin =
      this.configService.get<string>(EnvironmentEnum.YT_DLP_PATH) ||
      process.env[EnvironmentEnum.YT_DLP_PATH] ||
      'yt-dlp';
    return new Promise((resolvePromise, rejectPromise) => {
      execFile(
        bin,
        args,
        { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const result = {
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
          };
          if (error) {
            (error as any).stdout = result.stdout;
            (error as any).stderr = result.stderr;
            rejectPromise(error);
          } else {
            resolvePromise(result);
          }
        },
      );
    });
  }

  private findDownloadedFile(
    folderName: string,
    printedPath?: string,
  ): string | undefined {
    const candidates = [
      folderName,
      printedPath,
      ...this.scanSiblingFiles(folderName),
    ].filter(Boolean) as string[];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
          return candidate;
        }
      } catch {}
    }
    return undefined;
  }

  private scanSiblingFiles(folderName: string): string[] {
    const dir = path.dirname(folderName);
    const base = path.parse(folderName).name;
    try {
      return fs
        .readdirSync(dir)
        .filter(
          (f) =>
            path.parse(f).name === base &&
            !f.endsWith('.part') &&
            !f.endsWith('.json') &&
            !f.endsWith('.webp'),
        )
        .map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  }

  private extractVideoId(url: string): string | undefined {
    const match =
      (url ?? '').match(/[?&]v=([\w-]{6,})/) ??
      (url ?? '').match(/youtu\.be\/([\w-]{6,})/);
    return match?.[1];
  }

  private removeFromArchive(archivePath: string, videoId?: string): void {
    if (!videoId || !fs.existsSync(archivePath)) return;
    try {
      const kept = fs
        .readFileSync(archivePath, 'utf8')
        .split('\n')
        .filter((line) => !line.includes(videoId));
      fs.writeFileSync(archivePath, kept.join('\n'), 'utf8');
    } catch {}
  }

  /**
   * Téléchargement yt-dlp façon Seal : processus externe en argv (pas de
   * shell), archive de reprise par playlist, fragments concurrents,
   * retries, métadonnées embarquées, pause anti-429 entre requêtes.
   */
  private async tryYtDlpDownload(
    track: TrackEntity,
    folderName: string,
  ): Promise<boolean> {
    const dir = path.dirname(folderName);
    const base = path.parse(folderName).name;
    const folderNoExt = path.join(dir, base);
    const format = this.utilsService.getAudioFormat();
    const archivePath = path.join(dir, '.ytdlp-archive.txt');
    const timeoutMs = parsePositiveInt(
      this.configService.get<string>(EnvironmentEnum.YTDLP_TIMEOUT_MS) ??
        process.env[EnvironmentEnum.YTDLP_TIMEOUT_MS],
      240_000,
    );
    const extraArgs = splitArgs(
      this.configService.get<string>(EnvironmentEnum.YT_DLP_EXTRA_ARGS) ??
        process.env[EnvironmentEnum.YT_DLP_EXTRA_ARGS],
    );
    const cookiesArgs =
      this.cookiesFilePath && fs.existsSync(this.cookiesFilePath)
        ? ['--cookies', this.cookiesFilePath]
        : [];

    // Stratégies player_client, de la plus fiable à la plus exotique.
    // Le client par défaut d'abord : sur beaucoup d'IP, mweb/ios/android ne
    // renvoient que des storyboards sans cookies/PO-token, et le client
    // "web" seul plante certaines versions de yt-dlp (vérifié en réel).
    const clientStrategies: Array<string | null> = [
      null,
      'youtube:player_client=mweb,ios',
      'youtube:player_client=android',
      'youtube:player_client=tv_embedded',
    ];

    const videoId = this.extractVideoId(track.youtubeUrl ?? '');

    for (const client of clientStrategies) {
      // Deux passages max : le 2e sert si l'archive disait "déjà fait"
      // alors que le fichier a disparu du disque.
      for (let attempt = 0; attempt < 2; attempt++) {
        const args = [
          '-x',
          // Sans -f explicite, le défaut "best" (muxé) échoue sur les clients
          // mobiles (mweb/ios/android) qui ne servent que des streams séparés.
          '-f',
          'bestaudio/best',
          '--audio-format',
          format,
          '--audio-quality',
          '0',
          '--embed-metadata',
          '--embed-thumbnail',
          '--download-archive',
          archivePath,
          '--continue',
          '--concurrent-fragments',
          '4',
          '--retries',
          '10',
          '--fragment-retries',
          '10',
          '--socket-timeout',
          '30',
          '--sleep-requests',
          '1',
          '--no-playlist',
          '--no-warnings',
          '--no-check-certificates',
          '--user-agent',
          USER_AGENT,
          ...cookiesArgs,
          ...extraArgs,
          ...(client ? ['--extractor-args', client] : []),
          '--print',
          'after_move:filepath',
          '-o',
          `${folderNoExt}.%(ext)s`,
          track.youtubeUrl,
        ];

        try {
          const { stdout } = await this.runYtDlp(args, timeoutMs);
          const printed = stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .pop();
          const found = this.findDownloadedFile(folderName, printed);
          if (found) {
            if (path.resolve(found) !== path.resolve(folderName)) {
              fs.renameSync(found, folderName);
            }
            return true;
          }
          this.logger.warn(
            `yt-dlp [${client}] exited OK but no file found (archive skip?), clearing archive entry and retrying`,
          );
          this.removeFromArchive(archivePath, videoId);
        } catch (e: any) {
          const errMsg = e?.stderr || e?.message || String(e);
          this.logger.warn(
            `yt-dlp strategy [${client}] failed: ${String(errMsg).slice(0, 500)}`,
          );
          break;
        }
      }
    }
    return false;
  }

  private downloadWithYtdlCore(
    track: TrackEntity,
    folderName: string,
  ): Promise<void> {
    return new Promise((res, reject) => {
      let isSettled = false;
      const cleanupAndReject = (err: any) => {
        if (isSettled) return;
        isSettled = true;
        try {
          if (fs.existsSync(folderName)) fs.unlinkSync(folderName);
        } catch {}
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
        .format(this.utilsService.getAudioFormat())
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
          'User-Agent': USER_AGENT,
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
