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
import { spawn, ChildProcess } from 'child_process';
import { UtilsService } from './utils.service';

const META_DATA_TITLE = '-metadata';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

enum StreamStates {
  Finish = 'finish',
  Error = 'error',
}

/** Levée quand un téléchargement/recherche est annulé par l'utilisateur (pas une erreur). */
export class DownloadCancelledError extends Error {
  constructor(message = 'Download cancelled by user') {
    super(message);
    this.name = 'DownloadCancelledError';
  }
}

export function isDownloadCancelled(err: any): boolean {
  return err instanceof DownloadCancelledError;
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

interface RunOptions {
  trackId?: number;
  onProgress?: (percent: number) => void;
  maxBuffer?: number;
}

export interface VideoCandidate {
  url: string;
  title: string;
  author: string;
  seconds: number;
}

@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);
  private agent: any = undefined;
  private cookiesFilePath?: string;

  /** Enfants yt-dlp en cours, par id de track (annulation). */
  private readonly activeChildren = new Map<number, ChildProcess>();
  private readonly cancelledTracks = new Set<number>();

  /** Callback de progression (branché par TrackService -> WebSocket). */
  onProgress?: (trackId: number, percent: number) => void;

  constructor(
    private readonly configService: ConfigService,
    private readonly utilsService: UtilsService,
  ) {
    this.initAgent();
  }

  private envValue(key: EnvironmentEnum): string | undefined {
    return (this.configService.get<string>(key) ?? process.env[key])?.trim();
  }

  private getYtDlpBinary(): string {
    return this.envValue(EnvironmentEnum.YT_DLP_PATH) || 'yt-dlp';
  }

  /**
   * Arguments runtime JS pour yt-dlp 2026.x (solver EJS YouTube).
   * Défaut : deno (installé dans l'image Docker), node en repli.
   * `YTDLP_JS_RUNTIME=none` ou vide désactive. Sans runtime présent,
   * yt-dlp ne fait qu'émettre un warning (vérifié) — jamais bloquant.
   */
  private getJsRuntimeArgs(): string[] {
    const raw = this.envValue(EnvironmentEnum.YTDLP_JS_RUNTIME) ?? 'deno,node';
    if (!raw || raw.toLowerCase() === 'none') return [];
    const args: string[] = [];
    for (const runtime of raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      args.push('--js-runtimes', runtime);
    }
    const remote =
      this.envValue(EnvironmentEnum.YTDLP_REMOTE_COMPONENTS) ?? 'ejs:github';
    if (remote && remote.toLowerCase() !== 'none') {
      args.push('--remote-components', remote);
    }
    return args;
  }

  private getCookiesArgs(): string[] {
    return this.cookiesFilePath && fs.existsSync(this.cookiesFilePath)
      ? ['--cookies', this.cookiesFilePath]
      : [];
  }

  /** Marque un track comme annulé et tue son processus yt-dlp en cours, s'il existe. */
  cancelDownload(trackId: number): void {
    const id = Number(trackId);
    this.cancelledTracks.add(id);
    const child = this.activeChildren.get(id);
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }

  isCancelled(trackId: number): boolean {
    return this.cancelledTracks.has(Number(trackId));
  }

  clearCancelled(trackId: number): void {
    this.cancelledTracks.delete(Number(trackId));
  }

  private throwIfCancelled(trackId?: number): void {
    if (trackId !== undefined && this.cancelledTracks.has(Number(trackId))) {
      throw new DownloadCancelledError();
    }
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
        if (process.env.RENDER) {
          this.logger.warn(
            'Running on Render (datacenter IP) without YouTube cookies: ' +
              'YouTube may block downloads ("Failed to extract any player response" / bot wall). ' +
              'Set YOUTUBE_COOKIES or YOUTUBE_COOKIES_BASE64 in the Render env vars.',
          );
        }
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

  /** Recherche via yt-dlp (`ytsearch10:` en flat-playlist). Même binaire que le download. */
  private async searchWithYtDlp(
    query: string,
    timeoutMs: number,
  ): Promise<VideoCandidate[]> {
    const args = [
      '--flat-playlist',
      '--dump-single-json',
      '--no-playlist',
      ...this.getJsRuntimeArgs(),
      ...this.getCookiesArgs(),
      `ytsearch10:${query}`,
    ];
    const { stdout } = await this.runYtDlp(args, timeoutMs, {
      maxBuffer: 20 * 1024 * 1024,
    });
    const data = JSON.parse(stdout);
    const entries: any[] = data?.entries ?? [];
    return entries
      .filter((e) => e?.id)
      .map((e) => ({
        url: e.url?.startsWith('http')
          ? e.url
          : `https://www.youtube.com/watch?v=${e.id}`,
        title: e.title ?? '',
        author: e.channel ?? e.uploader ?? '',
        seconds: Number(e.duration ?? 0),
      }));
  }

  private async searchWithYts(
    query: string,
    timeoutMs: number,
  ): Promise<VideoCandidate[]> {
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
    const videos: any[] = searchResult?.videos ?? [];
    return videos.map((v) => ({
      url: v.url ?? '',
      title: v.title ?? '',
      author: v.author?.name ?? '',
      seconds: Number(v.seconds ?? 0),
    }));
  }

  /**
   * Construit des requêtes de recherche YouTube du plus précis au plus simple :
   * 1) Artiste(s) - Titre (espaces insécables \u00A0 normalisés)
   * 2) 1er artiste - Titre sans mentions (feat./with/album) si différent
   */
  buildSearchQueries(artist: string, name: string): string[] {
    const cleanSpaces = (s: string) =>
      (s ?? '').replace(/[\u00A0\s]+/g, ' ').trim();
    const rawArtist = cleanSpaces(artist);
    const rawName = cleanSpaces(name);

    const primaryArtist = cleanSpaces(
      rawArtist.split(/,|&|\b(?:feat\.?|ft\.?|with|x)\b/i)[0] ?? rawArtist,
    );
    const simplifiedName = cleanSpaces(
      rawName
        .replace(/[\[(](?:feat\.?|ft\.?|with)\b[^\])]*[\])]/gi, '')
        .replace(/\b(?:feat\.?|ft\.?)\b[^-]*$/gi, '')
        .replace(/\s+-\s+.*$/, ''),
    );

    const queries = [
      `${rawArtist} - ${rawName}`,
      `${primaryArtist} - ${simplifiedName || rawName}`,
    ].filter((q) => q !== ' - ' && q.length > 2);

    return Array.from(new Set(queries));
  }

  /**
   * Recherche YouTube avec scoring : ne prend pas aveuglément videos[0]
   * (karaokés, covers, boucles de 10 h...). Bonus titre/artiste/durée,
   * pénalités sur les variantes indésirables.
   * Moteur : SEARCH_ENGINE=yts (défaut, yt-search) ou ytdlp (binaire yt-dlp).
   * En mode yts, retente avec une requête simplifiée puis repli yt-dlp si 0 résultat.
   */
  async findOnYoutubeOne(
    artist: string,
    name: string,
    durationMs?: number,
  ): Promise<string> {
    const queries = this.buildSearchQueries(artist, name);
    const primaryQuery = queries[0];
    this.logger.debug(`Searching "${primaryQuery}" on YT`);
    const engine = (
      this.envValue(EnvironmentEnum.SEARCH_ENGINE) ?? 'yts'
    ).toLowerCase();
    // yt-dlp à froid (EJS distant) peut dépasser 30 s : 60 s par défaut.
    const timeoutMs = parsePositiveInt(
      this.envValue(EnvironmentEnum.SEARCH_TIMEOUT_MS),
      engine === 'ytdlp' ? 60_000 : 30_000,
    );

    let candidates: VideoCandidate[] = [];
    let lastError: any;

    for (const q of queries) {
      try {
        const res =
          engine === 'ytdlp'
            ? await this.searchWithYtDlp(q, timeoutMs)
            : await this.searchWithYts(q, timeoutMs);
        if (res.length) {
          candidates = res;
          break;
        }
      } catch (err: any) {
        lastError = err;
      }
    }

    // Repli automatique sur yt-dlp si yts n'a rien trouvé (ou a échoué)
    if (!candidates.length && engine !== 'ytdlp') {
      const fallbackQuery = queries[queries.length - 1] ?? primaryQuery;
      const ytdlpTimeout = parsePositiveInt(
        this.envValue(EnvironmentEnum.SEARCH_TIMEOUT_MS),
        60_000,
      );
      try {
        this.logger.debug(
          `yts returned no results for "${primaryQuery}", trying yt-dlp fallback ("${fallbackQuery}")`,
        );
        candidates = await this.searchWithYtDlp(fallbackQuery, ytdlpTimeout);
      } catch (err: any) {
        this.logger.debug(
          `yt-dlp search fallback failed for "${fallbackQuery}": ${err?.message || err}`,
        );
      }
    }

    candidates = candidates.slice(0, 10);
    if (!candidates.length) {
      if (lastError) {
        throw lastError;
      }
      throw new Error(`No YouTube video found for "${primaryQuery}"`);
    }

    const best = this.pickBestCandidate(candidates, artist, name, durationMs);
    if (!best?.url) {
      throw new Error(`No usable YouTube video found for "${primaryQuery}"`);
    }
    this.logger.debug(
      `Found "${primaryQuery}" -> ${best.url} (score ${Math.round(best.score)}, "${best.title}")`,
    );
    return best.url;
  }

  private pickBestCandidate(
    videos: VideoCandidate[],
    artist: string,
    name: string,
    durationMs?: number,
  ): (VideoCandidate & { score: number }) | undefined {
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

    let best: (VideoCandidate & { score: number }) | undefined;
    for (const video of videos) {
      const title = normalizeText(video.title ?? '');
      const author = normalizeText(video.author ?? '');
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
      if (!best || score > best.score) {
        best = { ...video, score };
      }
    }
    return best;
  }

  async downloadAndFormat(
    track: TrackEntity,
    folderName: string,
  ): Promise<void> {
    this.logger.debug(
      `Downloading ${track.artist} - ${track.name} (${track.youtubeUrl})`,
    );
    this.throwIfCancelled(track.id);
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

    this.throwIfCancelled(track.id);
    this.logger.debug(`Falling back to ytdl-core for ${track.name}`);
    return this.downloadWithYtdlCore(track, folderName);
  }

  /**
   * Lance yt-dlp via spawn (pas de shell) en streamant stdout/stderr :
   * progression parsée en direct, annulation possible, timeout dur.
   */
  private runYtDlp(
    args: string[],
    timeoutMs: number,
    options: RunOptions = {},
  ): Promise<RunResult> {
    const bin = this.getYtDlpBinary();
    const maxBuffer = options.maxBuffer ?? 10 * 1024 * 1024;
    return new Promise((resolvePromise, rejectPromise) => {
      let child: ChildProcess;
      try {
        child = spawn(bin, args, { windowsHide: true });
      } catch (err: any) {
        rejectPromise(
          new Error(`Failed to spawn yt-dlp (${bin}): ${err?.message || err}`),
        );
        return;
      }

      if (options.trackId !== undefined) {
        this.activeChildren.set(options.trackId, child);
      }

      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      let lastPercent = -1;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {}
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        if (
          options.trackId !== undefined &&
          this.activeChildren.get(options.trackId) === child
        ) {
          this.activeChildren.delete(options.trackId);
        }
      };

      const handleChunk = (chunk: Buffer, isStderr: boolean) => {
        const text = chunk.toString('utf8');
        if (isStderr) {
          stderr = (stderr + text).slice(-2 * 1024 * 1024);
        } else {
          stdout = (stdout + text).slice(-maxBuffer);
        }
        if (options.onProgress && options.trackId !== undefined) {
          const matches = [...text.matchAll(/(\d{1,3}(?:\.\d+)?)% of/g)];
          if (matches.length) {
            const percent = Math.min(
              100,
              Math.max(0, Math.round(Number(matches[matches.length - 1][1]))),
            );
            if (percent !== lastPercent) {
              lastPercent = percent;
              options.onProgress(percent);
            }
          }
        }
      };

      child.stdout?.on('data', (c: Buffer) => handleChunk(c, false));
      child.stderr?.on('data', (c: Buffer) => handleChunk(c, true));

      child.on('error', (err: any) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (
          options.trackId !== undefined &&
          this.cancelledTracks.has(options.trackId)
        ) {
          rejectPromise(new DownloadCancelledError());
          return;
        }
        const hint =
          err?.code === 'ENOENT'
            ? `yt-dlp binary not found: "${bin}". Install yt-dlp or set YT_DLP_PATH.`
            : err?.message || String(err);
        const wrapped: any = new Error(hint);
        wrapped.stdout = stdout;
        wrapped.stderr = stderr;
        rejectPromise(wrapped);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (
          options.trackId !== undefined &&
          this.cancelledTracks.has(options.trackId)
        ) {
          rejectPromise(new DownloadCancelledError());
          return;
        }
        if (code === 0) {
          resolvePromise({ stdout, stderr });
        } else {
          const wrapped: any = new Error(
            timedOut
              ? `yt-dlp timed out after ${timeoutMs}ms`
              : `yt-dlp exited with code ${code}`,
          );
          wrapped.stdout = stdout;
          wrapped.stderr = stderr;
          rejectPromise(wrapped);
        }
      });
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

  private lastErrorLines(text: string, maxChars = 900): string {
    const cleaned = (text ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-6)
      .join(' | ');
    return cleaned.slice(0, maxChars) || 'no yt-dlp output';
  }

  /**
   * Téléchargement yt-dlp façon Seal : processus externe en argv (pas de
   * shell), archive de reprise par playlist, fragments concurrents,
   * retries, métadonnées embarquées, pause anti-429 entre requêtes.
   *
   * Y10 (Render) : pas de `--user-agent` desktop forcé sur les clients
   * mobiles/TV (yt-dlp utilise l'UA natif de chaque player_client),
   * runtime JS deno/node + solver EJS pour yt-dlp 2026.x, retries
   * contenus (3) pour échouer vite, warnings yt-dlp conservés dans les
   * logs d'erreur (plus de `--no-warnings` aveugle).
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
      this.envValue(EnvironmentEnum.YTDLP_TIMEOUT_MS),
      240_000,
    );
    const extraArgs = splitArgs(
      this.envValue(EnvironmentEnum.YT_DLP_EXTRA_ARGS),
    );
    const cookiesArgs = this.getCookiesArgs();
    const jsRuntimeArgs = this.getJsRuntimeArgs();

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
      this.throwIfCancelled(track.id);
      // Deux passages max : le 2e sert si l'archive disait "déjà fait"
      // alors que le fichier a disparu du disque.
      for (let attempt = 0; attempt < 2; attempt++) {
        this.throwIfCancelled(track.id);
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
          '2',
          '--retries',
          '3',
          '--fragment-retries',
          '3',
          '--socket-timeout',
          '30',
          '--sleep-requests',
          '1',
          '--no-playlist',
          '--no-check-certificates',
          '--progress',
          '--newline',
          ...jsRuntimeArgs,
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
          const { stdout } = await this.runYtDlp(args, timeoutMs, {
            trackId: track.id,
            onProgress: (percent) => this.onProgress?.(track.id, percent),
          });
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
            `yt-dlp [${client ?? 'default'}] exited OK but no file found (archive skip?), clearing archive entry and retrying`,
          );
          this.removeFromArchive(archivePath, videoId);
        } catch (e: any) {
          if (isDownloadCancelled(e)) {
            throw e;
          }
          const errMsg = e?.stderr || e?.message || String(e);
          this.logger.warn(
            `yt-dlp strategy [${client ?? 'default'}] failed: ${this.lastErrorLines(String(errMsg))}`,
          );
          break;
        }
      }
    }
    this.throwIfCancelled(track.id);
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
