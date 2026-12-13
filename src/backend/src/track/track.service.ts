import { Injectable, Logger, NotFoundException } from '@nestjs/common';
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
export class TrackService implements OnGatewayConnection {
  @WebSocketServer() io: Server;
  private readonly logger = new Logger(TrackService.name);
  private readonly cancelledTracks = new Set<number>();
  private readonly trackClientMap = new Map<number, string>();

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
    this.emit(
      WsTrackOperation.Delete,
      { id },
      existing?.playlist?.clientId,
    );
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

  /**
   * Création en masse (longues playlists) : un seul INSERT, un seul
   * addBulk, un seul événement WS. La réponse HTTP de création de
   * playlist ne dépend plus du nombre de titres.
   */
  async createMany(
    tracks: Array<Partial<TrackEntity>>,
    playlist: PlaylistEntity,
  ): Promise<TrackEntity[]> {
    const seen = new Set<string>();
    const unique = tracks.filter((t) => {
      if (!t?.name) return false;
      const key =
        `${t.artist ?? ''}|${t.name}|${t.spotifyUrl ?? ''}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!unique.length) return [];

    const now = Date.now();
    const entities = unique.map((t) =>
      this.repository.create({
        ...t,
        createdAt: (t as TrackEntity).createdAt || now,
        playlist,
      }),
    );
    const saved = await this.repository.save(entities);

    await this.trackSearchQueue.addBulk(
      saved.map((track) => ({
        name: '',
        data: track,
        opts: { jobId: `${SEARCH_JOB_PREFIX}${track.id}` },
      })),
    );

    if (playlist.clientId) {
      for (const track of saved) {
        this.trackClientMap.set(track.id, playlist.clientId);
      }
    }

    this.emit(
      WsTrackOperation.BatchNew,
      {
        tracks: saved.map((t) => this.withPlaylistId(t)),
        playlistId: playlist.id,
      },
      playlist.clientId,
    );
    return saved;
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
