import { Injectable } from '@angular/core';
import {createStore} from "@ngneat/elf";
import {deleteEntities, selectManyByPredicate, updateEntities, upsertEntities, withEntities} from "@ngneat/elf-entities";
import {Socket} from "ngx-socket-io";
import {map, Observable, tap} from "rxjs";
import {HttpClient} from "@angular/common/http";
import {Track, TrackStatusEnum} from "../models/track";

const STORE_NAME = 'track';
const ENDPOINT = '/api/track';
enum WsTrackOperation {
  New = 'trackNew',
  BatchNew = 'tracksNew',
  Update = 'trackUpdate',
  Delete = 'trackDelete',
  Progress = 'trackProgress',
}

@Injectable({
  providedIn: 'root'
})
export class TrackService {

  private store = createStore(
    { name: STORE_NAME },
    withEntities<Track>(),
  );

  getAllByPlaylist(id: number, status?: TrackStatusEnum): Observable<Track[]> {
    return this.store.pipe(
      selectManyByPredicate((track) => track?.playlistId === id),
      map(data => data.filter(item => status === undefined || item.status === status)),
    );
  }

  getCompletedByPlaylist(id: number): Observable<Track[]> {
    return this.getAllByPlaylist(id, TrackStatusEnum.Completed);
  }

  getErrorByPlaylist(id: number): Observable<Track[]> {
    return this.getAllByPlaylist(id, TrackStatusEnum.Error);
  }

  constructor(
    private readonly http: HttpClient,
    private readonly socket: Socket,
  ) {
    this.initWsConnection();
  }

  fetch(playlistId: number): void {
    this.http.get<Track[]>(`${ENDPOINT}/playlist/${playlistId}`).pipe(
      tap((data: Track[]) => this.store.update(upsertEntities(data.map(track => ({...track, playlistId}))))),
    ).subscribe();
  }

  delete(id: number): void {
    this.http.delete(`${ENDPOINT}/${id}`).subscribe();
  }

  retry(id: number): void {
    this.http.get(`${ENDPOINT}/retry/${id}`).subscribe();
  }

  cancelPlaylistDownloads(playlistId: number): void {
    this.http.post(`${ENDPOINT}/playlist/${playlistId}/cancel`, {}).subscribe();
  }

  private initWsConnection(): void {
    this.socket.on(WsTrackOperation.Update, (track: Track) => {
      // Ignore les payloads partiels sans id (anciens serveurs) : ils créeraient
      // une entité fantôme dans le store et casseraient la liste.
      if (!track?.id) return;
      const playlistId = track.playlistId ?? (track as any).playlist?.id;
      this.store.update(upsertEntities({
        ...track,
        playlistId,
        progress: track.status === TrackStatusEnum.Downloading ? track.progress : undefined,
      }));
    });
    this.socket.on(WsTrackOperation.Delete, ({id}: {id: number}) => this.store.update(deleteEntities(id)));
    this.socket.on(WsTrackOperation.New, ({track, playlistId}: {track: Track, playlistId: number}) =>
      this.store.update(upsertEntities([{...track, playlistId}]))
    );
    // Batch des longues playlists : un seul upsert pour des centaines de titres.
    this.socket.on(WsTrackOperation.BatchNew, ({tracks, playlistId}: {tracks: Track[], playlistId: number}) => {
      if (!Array.isArray(tracks) || !tracks.length) return;
      this.store.update(upsertEntities(tracks.map(track => ({
        ...track,
        playlistId: track.playlistId ?? playlistId,
      }))));
    });
    // Progression fine du téléchargement (sans recharger le track complet).
    this.socket.on(WsTrackOperation.Progress, ({id, percent}: {id: number, percent: number}) => {
      if (id === undefined || percent === undefined) return;
      this.store.update(updateEntities(id, {progress: percent}));
    });
  }
}
