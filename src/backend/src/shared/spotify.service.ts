import { Injectable, Logger } from '@nestjs/common';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fetchFn = require('isomorphic-unfetch');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getDetails } = require('spotify-url-info')(fetchFn);

export interface SpotifyTrack {
  artist: string;
  name: string;
  previewUrl?: string;
  uri?: string;
  /** Durée en millisecondes, si connue. */
  duration?: number;
}

export interface SpotifyDetail {
  name: string;
  tracks: SpotifyTrack[];
}

const PAGE_SIZE = 100;
const FETCH_TIMEOUT_MS = 15000;

interface SpotifyRef {
  type: 'playlist' | 'album' | 'track';
  id: string;
}

function parseSpotifyRef(url: string): SpotifyRef | null {
  const match = (url ?? '').match(/(playlist|album|track)\/([A-Za-z0-9]{10,})/);
  if (!match) return null;
  return { type: match[1] as SpotifyRef['type'], id: match[2] };
}

/** Normalise une durée Spotify (ms via API, valeur brute du embed) en ms. */
export function normalizeDurationMs(raw: any): number | undefined {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  // L'embed renvoie des millisecondes ; une valeur < 10 000 serait des secondes.
  return value < 10000 ? Math.round(value * 1000) : Math.round(value);
}

@Injectable()
export class SpotifyService {
  private readonly logger = new Logger(SpotifyService.name);
  private accessToken?: { value: string; expiresAt: number };

  private async fetchWithTimeout(url: string, init: any = {}): Promise<any> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchFn(url, { ...init, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Spotify request failed (${res.status}) for ${url}`);
      }
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Token anonyme du lecteur web Spotify. Sert uniquement à paginer l'API
   * officielle par tranches de 100 (les longues playlists dépassent la page
   * embed lue par spotify-url-info). Mis en cache jusqu'à expiration.
   */
  private async getAccessToken(embedUri?: string): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) {
      return this.accessToken.value;
    }
    try {
      return await this.tokenFromWebPlayer();
    } catch (err: any) {
      this.logger.debug(
        `Web-player token failed (${err?.message || err}), trying embed-page token`,
      );
      return this.tokenFromEmbed(embedUri);
    }
  }

  private async tokenFromWebPlayer(): Promise<string> {
    const res = await this.fetchWithTimeout(
      'https://open.spotify.com/get_access_token?reason=transport&productType=web_player',
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        },
      },
    );
    const data = await res.json();
    if (!data?.accessToken) {
      throw new Error('No anonymous Spotify access token returned');
    }
    const expiresAt = data.accessTokenExpirationTimestampMs
      ? Number(data.accessTokenExpirationTimestampMs)
      : Date.now() + 30 * 60_000;
    this.accessToken = { value: data.accessToken, expiresAt };
    return data.accessToken;
  }

  /** Même méthode que yt-dlp : le token est dans la page embed de la ressource. */
  private async tokenFromEmbed(embedUri?: string): Promise<string> {
    if (!embedUri) {
      throw new Error('No Spotify token source available');
    }
    const res = await this.fetchWithTimeout(
      `https://embed.spotify.com/?uri=${encodeURIComponent(embedUri)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        },
      },
    );
    const html = await res.text();
    const match = html.match(/"accessToken"\s*:\s*"([^"]+)"/);
    const expiryMatch = html.match(
      /"accessTokenExpirationTimestampMs"\s*:\s*(\d+)/,
    );
    if (!match?.[1]) {
      throw new Error('No access token found in Spotify embed page');
    }
    this.accessToken = {
      value: match[1],
      expiresAt: expiryMatch
        ? Number(expiryMatch[1])
        : Date.now() + 30 * 60_000,
    };
    return match[1];
  }

  private async apiGet(path: string): Promise<any> {
    const token = await this.getAccessToken();
    const res = await this.fetchWithTimeout(
      `https://api.spotify.com/v1/${path}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return res.json();
  }

  private mapApiTrack(item: any): SpotifyTrack | null {
    const track = item?.track ?? item;
    if (!track?.name) return null;
    const artist = (track.artists ?? [])
      .map((a: any) => a?.name)
      .filter(Boolean)
      .join(', ');
    return {
      artist: artist || 'Unknown artist',
      name: track.name,
      previewUrl: track.preview_url ?? undefined,
      uri: track.uri ?? undefined,
      duration: normalizeDurationMs(track.duration_ms),
    };
  }

  /**
   * Récupère la playlist/album en entier via l'API paginée.
   * Lève une erreur en cas d'échec : l'appelant retombe sur l'embed.
   */
  private async getDetailViaApi(ref: SpotifyRef): Promise<SpotifyDetail> {
    // Amorce le cache token (web-player, sinon embed) avant les appels paginés.
    await this.getAccessToken(`spotify:${ref.type}:${ref.id}`);
    if (ref.type === 'track') {
      const track = await this.apiGet(`tracks/${ref.id}`);
      const mapped = this.mapApiTrack(track);
      if (!mapped) throw new Error('Empty Spotify track response');
      return { name: track.name, tracks: [mapped] };
    }

    const meta = await this.apiGet(`${ref.type}s/${ref.id}?fields=name`);
    const tracks: SpotifyTrack[] = [];
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;
    while (offset < total) {
      const page = await this.apiGet(
        `${ref.type}s/${ref.id}/tracks?limit=${PAGE_SIZE}&offset=${offset}&fields=total,next,items(track(name,artists(name),duration_ms,preview_url,uri))`,
      );
      total = Number(page?.total ?? 0);
      const items: any[] = page?.items ?? [];
      if (!items.length) break;
      for (const item of items) {
        const mapped = this.mapApiTrack(item);
        if (mapped) tracks.push(mapped);
      }
      offset += items.length;
      if (!page?.next) break;
    }
    if (!tracks.length) {
      throw new Error(`No tracks returned by Spotify API for ${ref.id}`);
    }
    return { name: meta?.name || 'Unknown playlist', tracks };
  }

  /** Repli historique : page embed Spotify (plafonnée à ~100 titres). */
  private async getDetailViaEmbed(spotifyUrl: string): Promise<SpotifyDetail> {
    const detail = await getDetails(spotifyUrl);
    const rawTracks: any[] = detail?.tracks ?? [];
    return {
      name:
        detail?.title ??
        detail?.preview?.title ??
        detail?.preview?.track ??
        'Unknown playlist',
      tracks: rawTracks
        .filter((t) => t?.name)
        .map((t) => ({
          artist: t.artist || 'Unknown artist',
          name: t.name,
          previewUrl: t.previewUrl ?? undefined,
          uri: t.uri ?? undefined,
          duration: normalizeDurationMs(t.duration),
        })),
    };
  }

  async getPlaylistDetail(spotifyUrl: string): Promise<SpotifyDetail> {
    this.logger.debug(`Get playlist ${spotifyUrl} on Spotify`);
    const ref = parseSpotifyRef(spotifyUrl);
    if (ref) {
      try {
        return await this.getDetailViaApi(ref);
      } catch (err: any) {
        this.logger.warn(
          `Spotify API pagination failed (${err?.message || err}), falling back to embed page`,
        );
      }
    }
    return this.getDetailViaEmbed(spotifyUrl);
  }

  async getPlaylistTracks(spotifyUrl: string): Promise<SpotifyTrack[]> {
    const detail = await this.getPlaylistDetail(spotifyUrl);
    return detail.tracks;
  }
}
