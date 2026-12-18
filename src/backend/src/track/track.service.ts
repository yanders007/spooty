import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TrackEntity, TrackStatusEnum } from './track.entity';
import { PlaylistEntity } from '../playlist/playlist.entity';
import { resolve } from 'path';
import * as path from 'path';
import * as fs from 'fs';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { emitToClient, joinClientRoom } from '../shared/client-id';
import { UtilsService } from '../shared/utils.service';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { YoutubeService, isDownloadCancelled } from '../shared/youtube.service';
import { trackDedupKeys } from '../shared/track-key';
import { EnvironmentEnum } from '../environmentEnum';
import { ConfigService } from '@nestjs/config';

enum WsTrackOperation {
  New = 'trackNew',
  BatchNew = 'tracksNew',
  Update = 'trackUpdate',
  Delete = 'trackDelete',
  Progress = 'trackProgress',
}

const SEARCH_JOB_PREFIX = 'id-';
const DOWNLOAD_JOB_PREFIX = 'dl-';

@WebSocketGateway()
@Injectable()
export class TrackService
  implements OnGatewayConnection, OnApplicationBootstrap
{
  @WebSocketServer() io: Server;
  private readonly logger = new Logger(TrackService.name);
  private readonly cancelledTracks = new Set<number>();
  private readonly trackClientMap = new Map<number, string>();

  /** Taille des sous-lots DB/WS : évite les requêtes géantes sur 400+ titres. */
  private static readonly DB_CHUNK_SIZE = 50;
  private static readonly WS_CHUNK_SIZE = 150;
  private static readonly QUEUE_CHUNK_SIZE = 100;

  handleConnection(client: Socket): void {
    joinClientRoom(client);
  }

  constructor(
    @InjectRepository(TrackEntity)
    private repository: Repository<TrackEntity>,
    @InjectQueue('track-download-processor') private trackDownloadQueue: Queue,
    @InjectQueue('track-search-processor') private trackSearchQueue: Queue,
    private readonly utilsService: UtilsService,
    private readonly youtubeService: YoutubeService,
    private readonly configService: ConfigService,
  ) {
    // Progression fine yt-dlp -> WS (le front met à jour la barre sans recharger le track).
    this.youtubeService.onProgress = (trackId: number, percent: number) => {
      this.emit(
        WsTrackOperation.Progress,
        { id: trackId, percent },
        this.trackClientMap.get(trackId),
      );
    };
  }

  private emit(event: string, payload: any, clientId?: string): void {
    emitToClient(this.io, clientId, event, payload);
  }

  private withPlaylistId(track: TrackEntity): any {
    return {
      ...track,
      playlistId: track.playlist?.id ?? (track as any).playlistId,
    };
  }

  getAll(
    where?: { [key: string]: any },
    relations: Record<string, boolean> = {},
  ): Promise<TrackEntity[]> {
    return this.repository.find({ where, relations });
  }

  getAllByPlaylist(id: number, clientId?: string): Promise<TrackEntity[]> {
    return this.repository.find({
      where: clientId ? { playlist: { id, clientId } } : { playlist: { id } },
      order: { id: 'ASC' },
    });
  }

  get(id: number): Promise<TrackEntity | null> {
    return this.repository.findOne({ where: { id }, relations: ['playlist'] });
  }

  async remove(id: number, clientId?: string): Promise<void> {
    const existing = await this.get(Number(id));
    if (
      clientId &&
      existing?.playlist?.clientId &&
      existing.playlist.clientId !== clientId
    ) {
      throw new NotFoundException(`Track ${id} not found`);
    }
    this.trackClientMap.delete(Number(id));
    await this.repository.delete(id);
    this.emit(WsTrackOperation.Delete, { id }, existing?.playlist?.clientId);
  }

  /** Supprime un éventuel ancien job (failed/completed) pour ne pas bloquer le nouvel ajout BullMQ. */
  private async removeJob(queue: Queue, jobId: string): Promise<void> {
    try {
      const existing = await queue.getJob(jobId);
      await existing?.remove();
    } catch {}
  }

  private async enqueueSearch(track: TrackEntity): Promise<void> {
    const jobId = `${SEARCH_JOB_PREFIX}${track.id}`;
    await this.removeJob(this.trackSearchQueue, jobId);
    await this.trackSearchQueue.add('', track, { jobId });
  }

  private async enqueueDownload(track: TrackEntity): Promise<void> {
    const jobId = `${DOWNLOAD_JOB_PREFIX}${track.id}`;
    await this.removeJob(this.trackDownloadQueue, jobId);
    await this.trackDownloadQueue.add('', track, { jobId });
  }

  async create(track: TrackEntity, playlist?: PlaylistEntity): Promise<void> {
    const savedTrack = await this.repository.save({
      ...track,
      createdAt: track.createdAt || Date.now(),
      playlist,
    });
    await this.enqueueSearch(savedTrack);
    if (playlist?.clientId) {
      this.trackClientMap.set(savedTrack.id, playlist.clientId);
    }
    this.emit(
      WsTrackOperation.New,
      {
        track: this.withPlaylistId(savedTrack),
        playlistId: playlist?.id,
      },
      playlist?.clientId,
    );
  }

  private duplicatesAllowed(): boolean {
    const raw = (
      this.configService.get<string>(EnvironmentEnum.ALLOW_DUPLICATES) ??
      process.env[EnvironmentEnum.ALLOW_DUPLICATES] ??
      ''
    )
      .toString()
      .trim()
      .toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      out.push(items.slice(i, i + size));
    }
    return out;
  }

  /**
   * Création en masse (longues playlists, 400+ titres) :
   *  - dédup dans le batch ET contre les titres déjà en DB de la playlist
   *    (re-POST de la même URL, job horaire concurrent, doubles clics...),
   *  - INSERT / jobs BullMQ / événements WS par chunks (aucune requête
   *    géante, la réponse HTTP ne dépend pas du nombre de titres).
   */
  async createMany(
    tracks: Array<Partial<TrackEntity>>,
    playlist: PlaylistEntity,
    options: { skipExistingCheck?: boolean } = {},
  ): Promise<TrackEntity[]> {
    if (!tracks?.length) return [];

    const seen = new Set<string>();
    const batchUnique = tracks.filter((t) => {
      if (!t?.name) return false;
      const keys = trackDedupKeys(t as TrackEntity);
      if (!keys.length) return false;
      if (keys.some((key) => seen.has(key))) return false;
      keys.forEach((key) => seen.add(key));
      return true;
    });
    if (!batchUnique.length) return [];

    let candidates = batchUnique;
    // Dédup contre la DB (désactivable via ALLOW_DUPLICATES=true).
    if (
      !options.skipExistingCheck &&
      !this.duplicatesAllowed() &&
      playlist?.id
    ) {
      try {
        const existing = await this.repository.find({
          where: { playlist: { id: playlist.id } },
        });
        const existingKeys = new Set<string>();
        for (const t of existing) {
          trackDedupKeys(t).forEach((key) => existingKeys.add(key));
        }
        candidates = batchUnique.filter(
          (t) =>
            !trackDedupKeys(t as TrackEntity).some((key) =>
              existingKeys.has(key),
            ),
        );
        if (candidates.length < batchUnique.length) {
          this.logger.log(
            `Playlist ${playlist.id}: ${batchUnique.length - candidates.length} duplicate(s) skipped (already in DB)`,
          );
        }
      } catch (err: any) {
        this.logger.warn(
          `DB dedup check failed, proceeding without it: ${err?.message || err}`,
        );
      }
    }
    if (!candidates.length) return [];

    const now = Date.now();
    const saved: TrackEntity[] = [];
    for (const chunk of this.chunk(candidates, TrackService.DB_CHUNK_SIZE)) {
      const entities = chunk.map((t) =>
        this.repository.create({
          ...t,
          createdAt: (t as TrackEntity).createdAt || now,
          playlist,
        }),
      );
      const inserted = await this.repository.save(entities);
      saved.push(...(Array.isArray(inserted) ? inserted : [inserted]));
    }

    for (const chunk of this.chunk(saved, TrackService.QUEUE_CHUNK_SIZE)) {
      await this.trackSearchQueue.addBulk(
        chunk.map((track) => ({
          name: '',
          data: track,
          opts: { jobId: `${SEARCH_JOB_PREFIX}${track.id}` },
        })),
      );
    }

    if (playlist.clientId) {
      for (const track of saved) {
        this.trackClientMap.set(track.id, playlist.clientId);
      }
    }

    // WS par chunks : un unique payload de 1000 titres pourrait dépasser
    // les limites de frame Socket.IO / saturer le navigateur.
    for (const chunk of this.chunk(saved, TrackService.WS_CHUNK_SIZE)) {
      this.emit(
        WsTrackOperation.BatchNew,
        {
          tracks: chunk.map((t) => this.withPlaylistId(t)),
          playlistId: playlist.id,
        },
        playlist.clientId,
      );
    }
    return saved;
  }

  /**
   * Reprise après redémarrage (Render redémarre souvent, Redis peut être
   * vidé) : les tracks restés en Searching/Queued/Downloading sont
   * ré-enfilés automatiquement au boot au lieu de rester coincés pour
   * toujours. Les fichiers déjà présents sont sautés par le downloader
   * (skip-if-exists), donc la reprise ne retélécharge pas ce qui est fait.
   */
  async recoverInterruptedTracks(): Promise<number> {
    const stuck = await this.repository.find({
      where: [
        { status: TrackStatusEnum.Searching },
        { status: TrackStatusEnum.Queued },
        { status: TrackStatusEnum.Downloading },
      ],
    });
    if (!stuck.length) return 0;
    this.logger.log(
      `Recovery: re-enqueueing ${stuck.length} interrupted track(s) after restart`,
    );
    for (const track of stuck) {
      try {
        await this.update(track.id, {
          status: TrackStatusEnum.New,
          error: undefined,
        });
        if (track.youtubeUrl) {
          await this.enqueueDownload({ ...track, status: TrackStatusEnum.New });
        } else {
          await this.enqueueSearch(track);
        }
      } catch (err: any) {
        this.logger.warn(
          `Recovery failed for track ${track.id}: ${err?.message || err}`,
        );
      }
    }
    return stuck.length;
  }

  onApplicationBootstrap(): void {
    // Petit délai : laisse BullMQ finir de se connecter à Redis.
    const timer = setTimeout(() => {
      this.recoverInterruptedTracks().catch((err: any) =>
        this.logger.warn(`Boot recovery failed: ${err?.message || err}`),
      );
    }, 2000);
    // Ne pas garder le process vivant juste pour ce timer (tests).
    (timer as any).unref?.();
  }

  async update(id: number, track: Partial<TrackEntity>): Promise<void> {
    await this.repository.update(id, track);
    // Toujours émettre le track complet (avec id + playlistId) :
    // un payload partiel sans id corrompt le store du frontend.
    const full = await this.get(id);
    const clientId =
      full?.playlist?.clientId ?? this.trackClientMap.get(Number(id));
    this.emit(
      WsTrackOperation.Update,
      full ? this.withPlaylistId(full) : { ...track, id },
      clientId,
    );
  }

  async retry(id: number, clientId?: string): Promise<void> {
    // @Param Express arrive en string : sans coercion, les Set/Map
    // indexés par id (nombre, depuis la DB) ne matchent jamais.
    id = Number(id);
    const track = await this.get(id);
    if (!track) return;
    if (
      clientId &&
      track.playlist?.clientId &&
      track.playlist.clientId !== clientId
    ) {
      throw new NotFoundException(`Track ${id} not found`);
    }
    this.cancelledTracks.delete(id);
    this.youtubeService.clearCancelled(id);
    await this.enqueueSearch(track);
    await this.update(id, { status: TrackStatusEnum.New, error: undefined });
  }

  /**
   * Annule les téléchargements/recherches en cours d'une playlist (façon Seal) :
   * tue le processus yt-dlp actif, retire les jobs des files, purge les
   * `.part`, et remet les tracks non terminés à New (retry unitaire possible).
   * Les titres déjà Completed ne sont pas touchés.
   */
  async cancelPlaylist(
    playlistId: number,
    clientId?: string,
  ): Promise<{ cancelled: number }> {
    playlistId = Number(playlistId);
    const tracks = await this.getAllByPlaylist(playlistId, clientId);
    const playlist = tracks[0]
      ? (await this.get(tracks[0].id))?.playlist
      : undefined;
    let cancelled = 0;
    for (const track of tracks) {
      if (
        track.status === TrackStatusEnum.Completed ||
        track.status === TrackStatusEnum.Error
      ) {
        continue;
      }
      cancelled++;
      this.cancelledTracks.add(track.id);
      this.youtubeService.cancelDownload(track.id);
      await this.removeJob(
        this.trackSearchQueue,
        `${SEARCH_JOB_PREFIX}${track.id}`,
      );
      await this.removeJob(
        this.trackDownloadQueue,
        `${DOWNLOAD_JOB_PREFIX}${track.id}`,
      );
      this.purgePartialFiles(track, playlist, tracks);
      await this.update(track.id, {
        status: TrackStatusEnum.New,
        error: undefined,
      });
    }
    this.logger.debug(
      `Cancelled ${cancelled} in-progress tracks of playlist ${playlistId}`,
    );
    return { cancelled };
  }

  private purgePartialFiles(
    track: TrackEntity,
    playlist: PlaylistEntity | undefined,
    siblings: TrackEntity[],
  ): void {
    try {
      const filePath = this.getFolderName(track, playlist, siblings);
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) return;
      for (const file of fs.readdirSync(dir)) {
        if (
          file.includes('.part') ||
          file.endsWith('.ytdl') ||
          file.includes('.part-Frag')
        ) {
          try {
            fs.unlinkSync(resolve(dir, file));
          } catch {}
        }
      }
    } catch {}
  }

  async findOnYoutube(track: TrackEntity): Promise<void> {
    const currentTrack = await this.get(track.id);
    if (!currentTrack) {
      return;
    }
    await this.update(currentTrack.id, {
      status: TrackStatusEnum.Searching,
    });
    try {
      const youtubeUrl = await this.youtubeService.findOnYoutubeOne(
        currentTrack.artist,
        currentTrack.name,
        currentTrack.duration,
      );
      const updatedTrack: Partial<TrackEntity> = {
        youtubeUrl,
        status: TrackStatusEnum.Queued,
        error: undefined,
      };
      await this.update(currentTrack.id, updatedTrack);
      await this.enqueueDownload({ ...currentTrack, ...updatedTrack });
    } catch (err: any) {
      if (isDownloadCancelled(err) || this.cancelledTracks.has(track.id)) {
        this.logger.debug(`Search cancelled for track ${track.id}`);
        return;
      }
      this.logger.error(
        `Search error for ${currentTrack.artist} - ${currentTrack.name}: ${err?.message || err}`,
      );
      await this.update(currentTrack.id, {
        error: String(err?.message || err),
        status: TrackStatusEnum.Error,
      });
    }
  }

  async downloadFromYoutube(track: TrackEntity): Promise<void> {
    const currentTrack = await this.get(track.id);
    if (!currentTrack) {
      return;
    }
    if (!currentTrack.youtubeUrl) {
      this.logger.warn(
        `Track ${currentTrack.id} missing YouTube URL, skipping download`,
      );
      await this.update(currentTrack.id, {
        status: TrackStatusEnum.Error,
        error: 'Missing YouTube URL',
      });
      return;
    }

    const playlist = currentTrack.playlist || track.playlist;
    if (playlist?.clientId) {
      this.trackClientMap.set(currentTrack.id, playlist.clientId);
    }
    const siblings = playlist
      ? await this.getAllByPlaylist(playlist.id)
      : undefined;
    const folderName = this.getFolderName(currentTrack, playlist, siblings);

    // Reprise façon Seal : le fichier est déjà là (restart/retry), on saute.
    try {
      if (fs.existsSync(folderName) && fs.statSync(folderName).size > 0) {
        this.logger.debug(
          `Track ${currentTrack.id} already downloaded, skipping`,
        );
        await this.update(currentTrack.id, {
          status: TrackStatusEnum.Completed,
          error: undefined,
        });
        return;
      }
    } catch {}

    await this.update(currentTrack.id, {
      status: TrackStatusEnum.Downloading,
    });
    let error: string | undefined;
    let cancelled = false;
    try {
      const dir = path.dirname(folderName);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      await this.youtubeService.downloadAndFormat(currentTrack, folderName);
    } catch (err: any) {
      if (
        isDownloadCancelled(err) ||
        this.cancelledTracks.has(currentTrack.id)
      ) {
        cancelled = true;
        this.logger.debug(`Download cancelled for track ${currentTrack.id}`);
      } else {
        this.logger.error(
          `Download error for track ${currentTrack.id}: ${err?.message || err}`,
        );
        error = String(err?.message || err);
      }
    }
    if (cancelled) {
      // cancelPlaylist a normalement déjà remis le statut à New. Mais si ce
      // job a démarré/après coup (statut repassé à Downloading par ce handler),
      // ne pas laisser le track coincé en Downloading pour toujours.
      const fresh = await this.get(currentTrack.id);
      if (fresh?.status === TrackStatusEnum.Downloading) {
        await this.update(currentTrack.id, {
          status: TrackStatusEnum.New,
          error: null as unknown as string,
        });
      }
      return;
    }
    const updatedTrack: Partial<TrackEntity> = {
      status: error ? TrackStatusEnum.Error : TrackStatusEnum.Completed,
      ...(error ? { error } : { error: undefined }),
    };
    await this.update(currentTrack.id, updatedTrack);
  }

  /**
   * Index d'un track parmi ceux de sa playlist dont le nom de fichier
   * nettoyé est identique (ex. "AC/DC - X" et "AC-DC - X" -> même fichier).
   * 0 = pas de collision, 1 = "(2)", 2 = "(3)"... Déterministe (tri par id).
   */
  getDuplicateIndex(track: TrackEntity, siblings?: TrackEntity[]): number {
    if (!siblings?.length || !track.id) return 0;
    const baseOf = (t: TrackEntity) =>
      this.utilsService.stripFileIllegalChars(`${t.artist} - ${t.name}`);
    const base = baseOf(track);
    const sameName = siblings
      .filter((t) => baseOf(t) === base)
      .sort((a, b) => a.id - b.id);
    const index = sameName.findIndex((t) => t.id === track.id);
    return index > 0 ? index : 0;
  }

  getTrackFileName(track: TrackEntity, duplicateIndex = 0): string {
    const fileName = `${track.artist} - ${track.name}`;
    const base =
      this.utilsService.stripFileIllegalChars(fileName) || 'untitled';
    const suffix = duplicateIndex > 0 ? ` (${duplicateIndex + 1})` : '';
    return `${base}${suffix}.${this.utilsService.getAudioFormat()}`;
  }

  getFolderName(
    track: TrackEntity,
    playlist?: PlaylistEntity,
    siblings?: TrackEntity[],
  ): string {
    const playlistName = playlist?.name || 'default';
    return resolve(
      this.utilsService.getPlaylistFolderPath(playlistName),
      this.getTrackFileName(track, this.getDuplicateIndex(track, siblings)),
    );
  }
}
