import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TrackEntity, TrackStatusEnum } from './track.entity';
import { PlaylistEntity } from '../playlist/playlist.entity';
import { resolve } from 'path';
import * as path from 'path';
import * as fs from 'fs';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';
import { UtilsService } from '../shared/utils.service';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { YoutubeService } from '../shared/youtube.service';

enum WsTrackOperation {
  New = 'trackNew',
  BatchNew = 'tracksNew',
  Update = 'trackUpdate',
  Delete = 'trackDelete',
}

const SEARCH_JOB_PREFIX = 'id-';
const DOWNLOAD_JOB_PREFIX = 'dl-';

@WebSocketGateway()
@Injectable()
export class TrackService {
  @WebSocketServer() io: Server;
  private readonly logger = new Logger(TrackService.name);

  constructor(
    @InjectRepository(TrackEntity)
    private repository: Repository<TrackEntity>,
    @InjectQueue('track-download-processor') private trackDownloadQueue: Queue,
    @InjectQueue('track-search-processor') private trackSearchQueue: Queue,
    private readonly utilsService: UtilsService,
    private readonly youtubeService: YoutubeService,
  ) {}

  private emit(event: string, payload: any): void {
    this.io?.emit(event, payload);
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

  getAllByPlaylist(id: number): Promise<TrackEntity[]> {
    return this.repository.find({
      where: { playlist: { id } },
      order: { id: 'ASC' },
    });
  }

  get(id: number): Promise<TrackEntity | null> {
    return this.repository.findOne({ where: { id }, relations: ['playlist'] });
  }

  async remove(id: number): Promise<void> {
    await this.repository.delete(id);
    this.emit(WsTrackOperation.Delete, { id });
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
    this.emit(WsTrackOperation.New, {
      track: this.withPlaylistId(savedTrack),
      playlistId: playlist?.id,
    });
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

    this.emit(WsTrackOperation.BatchNew, {
      tracks: saved.map((t) => this.withPlaylistId(t)),
      playlistId: playlist.id,
    });
    return saved;
  }

  async update(id: number, track: Partial<TrackEntity>): Promise<void> {
    await this.repository.update(id, track);
    // Toujours émettre le track complet (avec id + playlistId) :
    // un payload partiel sans id corrompt le store du frontend.
    const full = await this.get(id);
    this.emit(
      WsTrackOperation.Update,
      full ? this.withPlaylistId(full) : { ...track, id },
    );
  }

  async retry(id: number): Promise<void> {
    const track = await this.get(id);
    if (!track) return;
    await this.enqueueSearch(track);
    await this.update(id, { status: TrackStatusEnum.New, error: undefined });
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
    const folderName = this.getFolderName(currentTrack, playlist);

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
    try {
      const dir = path.dirname(folderName);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      await this.youtubeService.downloadAndFormat(currentTrack, folderName);
    } catch (err: any) {
      this.logger.error(
        `Download error for track ${currentTrack.id}: ${err?.message || err}`,
      );
      error = String(err?.message || err);
    }
    const updatedTrack: Partial<TrackEntity> = {
      status: error ? TrackStatusEnum.Error : TrackStatusEnum.Completed,
      ...(error ? { error } : { error: undefined }),
    };
    await this.update(currentTrack.id, updatedTrack);
  }

  getTrackFileName(track: TrackEntity): string {
    const fileName = `${track.artist} - ${track.name}`;
    return `${this.utilsService.stripFileIllegalChars(fileName) || 'untitled'}.${this.utilsService.getAudioFormat()}`;
  }

  getFolderName(track: TrackEntity, playlist?: PlaylistEntity): string {
    const playlistName = playlist?.name || 'default';
    return resolve(
      this.utilsService.getPlaylistFolderPath(playlistName),
      this.getTrackFileName(track),
    );
  }
}
