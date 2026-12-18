import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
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
    if (
      !existing ||
      (clientId && existing.clientId && existing.clientId !== clientId)
    ) {
      throw new NotFoundException(`Playlist ${id} not found`);
    }
    return existing;
  }

  async remove(id: number, clientId?: string): Promise<void> {
    const existing = await this.assertOwner(id, clientId);
    await this.repository.delete(id);
    emitToClient(this.io, existing.clientId, WsPlaylistOperation.Delete, {
      id,
    });
  }

  private toTrackEntities(tracks: SpotifyTrack[]) {
    return tracks
      .filter((track) => track?.name)
      .map((track) => ({
        artist: track.artist,
        name: track.name,
        spotifyUrl: track.previewUrl ?? '',
        spotifyUri: track.uri,
        duration: track.duration,
      }));
  }

  /**
   * Playlist déjà existante avec la même URL Spotify (et le même client) ?
   * On la réutilise au lieu d'en créer une copie : c'est LA source n°1 de
   * doublons (double POST, re-clic pendant la création, partage de lien).
   * La réutilisation rafraîchit les titres manquants (dédup gère le reste).
   */
  private async findDuplicatePlaylist(
    spotifyUrl: string,
    clientId?: string,
  ): Promise<PlaylistEntity | undefined> {
    // Sans clientId on ne peut pas savoir à qui appartient la playlist :
    // on ne déduplique que quand les deux côtés ont le même clientId
    // (les vieux clients / usages API sans clientId gardent l'ancien comportement).
    if (!clientId) return undefined;
    const sameUrl = await this.repository.find({
      where: { spotifyUrl },
    });
    return sameUrl.find((p) => p.clientId === clientId);
  }

  /**
   * (Re)synchronise une playlist existante avec Spotify : met à jour le nom,
   * efface l'erreur, et crée les titres manquants (createMany déduplique).
   * Utilisée par la réutilisation de playlist ET par le job horaire.
   */
  async syncPlaylistTracks(playlist: PlaylistEntity): Promise<number> {
    const detail = await this.spotifyService.getPlaylistDetail(
      playlist.spotifyUrl,
    );
    const updates: Partial<PlaylistEntity> = {
      name: detail.name,
      error: undefined,
    };
    this.createPlaylistFolderStructure(detail.name);
    await this.repository.update(playlist.id, updates);
    playlist.name = detail.name;
    playlist.error = undefined;
    const added = await this.trackService.createMany(
      this.toTrackEntities(detail.tracks ?? []),
      playlist,
    );
    emitToClient(this.io, playlist.clientId, WsPlaylistOperation.Update, {
      ...playlist,
      ...updates,
    });
    return added.length;
  }

  async create(playlist: PlaylistEntity): Promise<void> {
    if (!playlist?.spotifyUrl?.trim()) {
      throw new BadRequestException('spotifyUrl is required');
    }
    const existing = await this.findDuplicatePlaylist(
      playlist.spotifyUrl,
      playlist.clientId,
    );
    if (existing) {
      this.logger.log(
        `Playlist for ${playlist.spotifyUrl} already exists (id ${existing.id}) — refreshing instead of duplicating`,
      );
      try {
        await this.syncPlaylistTracks(existing);
      } catch (err: any) {
        this.logger.warn(
          `Refresh of existing playlist ${existing.id} failed: ${err?.message || err}`,
        );
        // Mise à jour directe : l'ownership est déjà établi par findDuplicatePlaylist.
        await this.repository.update(existing.id, { error: String(err) });
        emitToClient(this.io, existing.clientId, WsPlaylistOperation.Update, {
          ...existing,
          error: String(err),
        });
      }
      return;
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
    emitToClient(
      this.io,
      savedPlaylist.clientId,
      WsPlaylistOperation.New,
      savedPlaylist,
    );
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
    emitToClient(
      this.io,
      dbPlaylist?.clientId,
      WsPlaylistOperation.Update,
      dbPlaylist,
    );
  }

  async retryFailedOfPlaylist(id: number, clientId?: string): Promise<void> {
    if (clientId) {
      await this.assertOwner(id, clientId);
    }
    const tracks = await this.trackService.getAllByPlaylist(id);
    const failed = tracks.filter((t) => t.status === TrackStatusEnum.Error);
    // Par lots de 10 : une playlist de 400 titres en erreur ne déclenche
    // pas 400 appels séquentiels (ni 400 appels simultanés).
    const CHUNK = 10;
    for (let i = 0; i < failed.length; i += CHUNK) {
      await Promise.all(
        failed
          .slice(i, i + CHUNK)
          .map((track) =>
            this.trackService.retry(track.id, clientId).catch(() => {}),
          ),
      );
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
        const added = await this.syncPlaylistTracks(playlist);
        if (added > 0) {
          this.logger.log(
            `Playlist ${playlist.id}: ${added} new track(s) added by hourly sync`,
          );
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
