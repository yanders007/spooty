import {Component, Input} from '@angular/core';
import {CommonModule, NgFor, NgSwitch, NgSwitchCase} from "@angular/common";
import {TrackService} from "../../services/track.service";
import {BehaviorSubject, combineLatest, map, Observable} from "rxjs";
import {Track, TrackStatusEnum} from "../../models/track";
import {getClientId} from "../../services/client-id";

const PAGE_SIZE = 100;

@Component({
    selector: 'app-track-list',
    imports: [CommonModule, NgFor, NgSwitch, NgSwitchCase],
    templateUrl: './track-list.component.html',
    styleUrl: './track-list.component.scss',
  standalone: true,
})
export class TrackListComponent {

  private visibleLimit$ = new BehaviorSubject<number>(PAGE_SIZE);

  @Input() set playlistId(value: number) {
    this.visibleLimit$.next(PAGE_SIZE);
    const tracks$ = this.service.getAllByPlaylist(value);
    this.tracks$ = tracks$;
    // Rendu limité : une playlist de 1000 titres ne crée pas 1000 lignes DOM.
    this.visibleTracks$ = combineLatest([tracks$, this.visibleLimit$]).pipe(
      map(([tracks, limit]) => ({
        visible: tracks.slice(0, limit),
        total: tracks.length,
        remaining: Math.max(0, tracks.length - limit),
      })),
    );
  }
  tracks$!: Observable<Track[]>;
  visibleTracks$!: Observable<{visible: Track[]; total: number; remaining: number}>;
  trackStatuses = TrackStatusEnum;

  constructor(
    private readonly service: TrackService,
  ) { }

  trackById = (_index: number, track: Track): number => track.id;

  private readonly apiToken = localStorage.getItem('SPOOTY_API_TOKEN') ?? '';
  private readonly clientId = getClientId();

  downloadHref(track: Track): string {
    const base = `/api/track/download/${track.id}`;
    const params = new URLSearchParams();
    if (this.apiToken) params.set('token', this.apiToken);
    if (this.clientId) params.set('clientId', this.clientId);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  showAll(): void {
    this.visibleLimit$.next(Number.MAX_SAFE_INTEGER);
  }

  delete(id: number): void {
    this.service.delete(id);
  }

  retry(id: number): void {
    this.service.retry(id);
  }
}
