export interface Track {
  id: number;
  artist: string;
  name: string;
  spotifyUrl: string;
  youtubeUrl: string;
  duration?: number;
  status: TrackStatusEnum;
  playlistId?: number;
  error?: string;
  /** Progression yt-dlp en temps réel (0-100), uniquement pendant Downloading. */
  progress?: number;
}

export enum TrackStatusEnum {
  New,
  Searching,
  Queued,
  Downloading,
  Completed,
  Error,
}
