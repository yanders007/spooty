import {Component, Input} from '@angular/core';
import {CommonModule, NgFor, NgSwitch, NgSwitchCase} from "@angular/common";
import {TrackService} from "../../services/track.service";
import {BehaviorSubject, combineLatest, map, Observable} from "rxjs";
import {Track, TrackStatusEnum} from "../../models/track";
import {getClientId} from "../../services/client-id";

const PAGE_SIZE = 100;

/** Normalise pour la recherche : accents/casse/ponctuation insensibles. */
function normalizeForFilter(text: string): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

@Component({
    selector: 'app-track-list',
    imports: [CommonModule, NgFor, NgSwitch, NgSwitchCase],
    templateUrl: './track-list.component.html',
    styleUrl: './track-list.component.scss',
  standalone: true,
})
export class TrackListComponent {

  private visibleLimit$ = new BehaviorSubject<number>(PAGE_SIZE);
  // Publics : utilisés dans le template (inputs de filtre).
  filterText$ = new BehaviorSubject<string>('');
  filterStatus$ = new BehaviorSubject<TrackStatusEnum | 'all'>('all');

  filterStatuses: Array<{ value: TrackStatusEnum | 'all'; label: string }> = [
    {value: 'all', label: 'Tous'},
    {value: TrackStatusEnum.Error, label: 'Erreurs'},
    {value: TrackStatusEnum.Completed, label: 'Terminés'},
    {value: TrackStatusEnum.Downloading, label: 'En cours'},
    {value: TrackStatusEnum.Searching, label: 'Recherche'},
    {value: TrackStatusEnum.Queued, label: 'En file'},
    {value: TrackStatusEnum.New, label: 'Nouveaux'},
  ];

  @Input() set playlistId(value: number) {
    this.visibleLimit$.next(PAGE_SIZE);
    this.filterText$.next('');
    this.filterStatus$.next('all');
    const tracks$ = this.service.getAllByPlaylist(value);
    this.tracks$ = tracks$;
    // Rendu limité : une playlist de 1000 titres ne crée pas 1000 lignes DOM.
    // Filtre texte + statut appliqués AVANT la limite -> on cherche/filtre
    // dans toute la playlist, même si seuls 100 titres sont rendus.
    this.visibleTracks$ = combineLatest([
      tracks$,
      this.visibleLimit$,
      this.filterText$,
      this.filterStatus$,
    ]).pipe(
      map(([tracks, limit, text, status]) => {
        const needle = normalizeForFilter(text);
        const filtered = tracks.filter((track) => {
          if (status !== 'all' && track.status !== status) return false;
          if (!needle) return true;
          return normalizeForFilter(`${track.artist} ${track.name}`).includes(needle);
        });
        return {
          visible: filtered.slice(0, limit),
          total: tracks.length,
          matching: filtered.length,
          remaining: Math.max(0, filtered.length - limit),
        };
      }),
    );
  }
  tracks$!: Observable<Track[]>;
  visibleTracks$!: Observable<{visible: Track[]; total: number; matching: number; remaining: number}>;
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

  onFilterText(value: string): void {
    this.filterText$.next(value);
    this.visibleLimit$.next(PAGE_SIZE);
  }

  onFilterStatus(value: string): void {
    // <select> renvoie des strings ; les statuts sont des enum numériques.
    this.filterStatus$.next(value === 'all' ? 'all' : (Number(value) as TrackStatusEnum));
    this.visibleLimit$.next(PAGE_SIZE);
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
