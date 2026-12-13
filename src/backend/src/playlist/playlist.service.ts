import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PlaylistEntity } from './playlist.entity';
import { TrackService } from '../track/track.service';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { emitToClient, joinClientRoom } from '../shared/client-id';
import * as fs from 'fs';
import { Interval } from '@nestjs/schedule';
import { TrackStatusEnum } from '../track/track.entity';
import { UtilsService } from '../shared/utils.service';
import { SpotifyService, SpotifyTrack } from '../shared/spotify.service';

enum WsPlaylistOperation {
  New = 'playlistNew',
  Update = 'playlistUpdate',
  Delete = 'playlistDelete',
}

@WebSocketGateway()
@Injectable()
export class PlaylistService implements OnGatewayConnection {
  @WebSocketServer() io: Server;
  private readonly logger = new Logger(PlaylistService.name);

  handleConnection(client: Socket): void {
    joinClientRoom(client);
  }

  constructor(
    @InjectRepository(PlaylistEntity)
    private repository: Repository<PlaylistEntity>,
    private readonly trackService: TrackService,
    private readonly utilsService: UtilsService,
    private readonly spotifyService: SpotifyService,
  ) {}

  findAll(
    relations: Record<string, boolean> = {},
    where?: Partial<PlaylistEntity>,
  ): Promise<PlaylistEntity[]> {
    return this.repository.find({ where, relations, order: { id: 'DESC' } });
  }

  findOne(id: number): Promise<PlaylistEntity | null> {
    return this.repository.findOneBy({ id });
  }

  async assertOwner(id: number, clientId?: string): Promise<PlaylistEntity> {
    const existing = await this.findOne(id);
    if (!existing || (clientId && existing.clientId && existing.clientId !== clientId)) {
      throw new NotFoundException(`Playlist ${id} not found`);
    }
    return existing;
  }

  async remove(id: number, clientId?: string): Promise<void> {
    const existing = await this.assertOwner(id, clientId);
    await this.repository.delete(id);
    emitToClient(this.io, existing.clientId, WsPlaylistOperation.Delete, { id });
  }

  private toTrackEntities(tracks: SpotifyTrack[]) {
    return tracks
      .filter((track) => track?.name)
      .map((track) => ({
        artist: track.artist,
        name: track.name,
        spotifyUrl: track.previewUrl ?? '',
        duration: track.duration,
      }));
  }

  async create(playlist: PlaylistEntity): Promise<void> {
    if (!playlist?.spotifyUrl?.trim()) {
      throw new BadRequestException('spotifyUrl is required');
    }
    let detail;
    let playlist2Save: PlaylistEntity;
    try {
      detail = await this.spotifyService.getPlaylistDetail(playlist.spotifyUrl);
      playlist2Save = { ...playlist, name: detail.name };
      this.createPlaylistFolderStructure(playlist2Save.name);
    } catch (err) {
      playlist2Save = { ...playlist, error: String(err) };
    }
    const savedPlaylist = await this.save(playlist2Save);
    // Bulk : la réponse HTTP ne dépend plus du nombre de titres
    // (crucial pour les playlists de plusieurs centaines de titres).
    await this.trackService.createMany(
      this.toTrackEntities(detail?.tracks ?? []),
      savedPlaylist,
    );
  }

  async save(playlist: PlaylistEntity): Promise<PlaylistEntity> {
    const savedPlaylist = await this.repository.save({
      ...playlist,
      createdAt: playlist.createdAt || Date.now(),
    });
    emitToClient(this.io, savedPlaylist.clientId, WsPlaylistOperation.New, savedPlaylist);
    return savedPlaylist;
  }

  async update(
    id: number,
    playlist: Partial<PlaylistEntity>,
    clientId?: string,
  ): Promise<void> {
    if (clientId) {
      await this.assertOwner(id, clientId);
    }
    await this.repository.update(id, playlist);
    const dbPlaylist = await this.findOne(id);
    emitToClient(this.io, dbPlaylist?.clientId, WsPlaylistOperation.Update, dbPlaylist);
  }

  async retryFailedOfPlaylist(id: number, clientId?: string): Promise<void> {
    if (clientId) {
      await this.assertOwner(id, clientId);
    }
    const tracks = await this.trackService.getAllByPlaylist(id);
    for (const track of tracks) {
      if (track.status === TrackStatusEnum.Error) {
        await this.trackService.retry(track.id);
      }
    }
  }

  private createPlaylistFolderStructure(playlistName: string): void {
    if (!playlistName) return;
    const playlistPath = this.utilsService.getPlaylistFolderPath(playlistName);
    if (!fs.existsSync(playlistPath)) {
      fs.mkdirSync(playlistPath, { recursive: true });
    }
  }

  @Interval(3_600_000)
  async checkActivePlaylists(): Promise<void> {
    const activePlaylists = await this.findAll({}, { active: true });
    for (const playlist of activePlaylists) {
      try {
        const tracks = await this.spotifyService.getPlaylistTracks(
          playlist.spotifyUrl,
        );
        this.createPlaylistFolderStructure(playlist.name);

        // Dédup en mémoire (1 requête) au lieu d'une requête par titre.
        const existing = await this.trackService.getAllByPlaylist(playlist.id);
        const existingKeys = new Set(
          existing.map((t) =>
            `${t.artist}|${t.name}|${t.spotifyUrl ?? ''}`.toLowerCase(),
          ),
        );
        const newTracks = this.toTrackEntities(tracks).filter(
          (t) =>
            !existingKeys.has(
              `${t.artist}|${t.name}|${t.spotifyUrl ?? ''}`.toLowerCase(),
            ),
        );
        if (newTracks.length) {
          await this.trackService.createMany(newTracks, playlist);
        }
      } catch (err) {
        this.logger.error(
          `Failed to refresh playlist ${playlist.id} (${playlist.spotifyUrl}): ${err}`,
        );
        await this.update(playlist.id, { ...playlist, error: String(err) });
      }
    }
  }
}
