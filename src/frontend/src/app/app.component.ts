import {Component} from '@angular/core';
import {FormsModule} from "@angular/forms";
import {CommonModule, NgFor} from "@angular/common";
import {PlaylistService, PlaylistStatusEnum} from "./services/playlist.service";
import {PlaylistBoxComponent} from "./components/playlist-box/playlist-box.component";

@Component({
    selector: 'app-root',
    imports: [CommonModule, FormsModule, NgFor, PlaylistBoxComponent],
    templateUrl: './app.component.html',
    styleUrl: './app.component.scss',
    standalone: true,
})
export class AppComponent {

  url = ''
  createLoading$ = this.playlistService.createLoading$;
  playlists$ = this.playlistService.all$;

  constructor(private readonly playlistService: PlaylistService) {
    this.fetchPlaylists();
  }

  fetchPlaylists(): void {
    this.playlistService.fetch();
  }

  download(): void {
    this.url && this.playlistService.create(this.url);
    this.url = '';
  }

  deleteCompleted(): void {
    this.playlistService.deleteAllByStatus(PlaylistStatusEnum.Completed);
  }

  deleteFailed(): void {
    this.playlistService.deleteAllByStatus(PlaylistStatusEnum.Error);
  }

  /** Token optionnel si le backend a `API_TOKEN` défini (recharge la page pour reconnecter le socket). */
  setApiToken(): void {
    const token = prompt('API token (empty to clear):', localStorage.getItem('SPOOTY_API_TOKEN') ?? '');
    if (token === null) return;
    if (token.trim()) {
      localStorage.setItem('SPOOTY_API_TOKEN', token.trim());
    } else {
      localStorage.removeItem('SPOOTY_API_TOKEN');
    }
    location.reload();
  }
}
