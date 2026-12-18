import { TrackService } from './track.service';
import { TrackStatusEnum } from './track.entity';
import {
  isSameTrack,
  normalizeTrackText,
  trackDedupKeys,
} from '../shared/track-key';

function makeService() {
  const config: any = { get: () => undefined };
  const repository: any = {
    create: (o: any) => o,
    save: jest.fn(async (input: any) => {
      const list = Array.isArray(input) ? input : [input];
      return list.map((t, i) => ({ id: i + 1, ...t, playlist: t.playlist }));
    }),
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    update: jest.fn(async () => {}),
    delete: jest.fn(async () => {}),
  };
  const queue: any = {
    add: jest.fn(async () => ({})),
    addBulk: jest.fn(async () => []),
    getJob: jest.fn(async () => undefined),
  };
  const utils: any = {
    stripFileIllegalChars: (s: string) => s.replace(/[/\\?%*:|"<>]/g, '-'),
    getAudioFormat: () => 'mp3',
    getPlaylistFolderPath: (n: string) => `/downloads/${n}`,
  };
  const youtube: any = {
    onProgress: undefined,
    cancelDownload: jest.fn(),
    clearCancelled: jest.fn(),
    findOnYoutubeOne: jest.fn(async () => 'https://youtube.com/watch?v=x'),
    downloadAndFormat: jest.fn(async () => {}),
  };
  const service = new TrackService(
    repository,
    queue,
    queue,
    utils,
    youtube,
    config,
  );
  return { service, repository, queue, youtube };
}

describe('TrackService', () => {
  const playlist: any = { id: 9, name: 'My Playlist' };

  it('createMany dedupes within the batch and enqueues once in bulk', async () => {
    const { service, queue } = makeService();
    const saved = await service.createMany(
      [
        { artist: 'A', name: 'One', spotifyUrl: 's1' },
        { artist: 'A', name: 'One', spotifyUrl: 's1' },
        { artist: 'A', name: 'Two', spotifyUrl: 's2' },
        { artist: '', name: '' } as any,
      ] as any,
      playlist,
    );
    expect(saved.length).toBe(2);
    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    expect(queue.addBulk.mock.calls[0][0].length).toBe(2);
  });

  it('disambiguates colliding file names with a (2) suffix', () => {
    const { service } = makeService();
    const t1: any = { id: 1, artist: 'AC/DC', name: 'Song' };
    const t2: any = { id: 2, artist: 'AC-DC', name: 'Song' };
    const siblings = [t1, t2];
    expect(service.getDuplicateIndex(t1, siblings)).toBe(0);
    expect(service.getDuplicateIndex(t2, siblings)).toBe(1);
    expect(
      service.getTrackFileName(t1, service.getDuplicateIndex(t1, siblings)),
    ).toBe('AC-DC - Song.mp3');
    expect(
      service.getTrackFileName(t2, service.getDuplicateIndex(t2, siblings)),
    ).toBe('AC-DC - Song (2).mp3');
    expect(service.getFolderName(t2, playlist, siblings)).toContain('(2)');
  });

  it('cancelPlaylist kills processes, removes jobs and resets only unfinished tracks', async () => {
    const { service, repository, queue, youtube } = makeService();
    const tracks: any[] = [
      { id: 1, artist: 'A', name: 'One', status: TrackStatusEnum.Downloading },
      { id: 2, artist: 'A', name: 'Two', status: TrackStatusEnum.Queued },
      { id: 3, artist: 'A', name: 'Three', status: TrackStatusEnum.Completed },
    ];
    repository.find.mockResolvedValue(tracks);
    repository.findOne.mockResolvedValue({ ...tracks[0], playlist });
    const removedJob = { remove: jest.fn(async () => {}) };
    queue.getJob.mockResolvedValue(removedJob);

    const result = await service.cancelPlaylist(9);
    expect(result.cancelled).toBe(2);
    expect(youtube.cancelDownload).toHaveBeenCalledWith(1);
    expect(youtube.cancelDownload).toHaveBeenCalledWith(2);
    expect(youtube.cancelDownload).not.toHaveBeenCalledWith(3);
    expect(removedJob.remove).toHaveBeenCalled();
    const updatedIds = repository.update.mock.calls.map((c: any[]) => c[0]);
    expect(updatedIds.includes(1)).toBe(true);
    expect(updatedIds.includes(2)).toBe(true);
    expect(updatedIds.includes(3)).toBe(false);
  });

  it('retry clears a previous cancellation and re-enqueues the search', async () => {
    const { service, repository, queue, youtube } = makeService();
    repository.findOne.mockResolvedValue({
      id: 5,
      artist: 'A',
      name: 'One',
      status: TrackStatusEnum.New,
      playlist,
    });
    await service.retry(5);
    expect(youtube.clearCancelled).toHaveBeenCalledWith(5);
    expect(queue.add).toHaveBeenCalled();
  });

  it('retry coerces Express string params to numeric ids (Set/Map keys)', async () => {
    const { service, repository, youtube } = makeService();
    repository.findOne.mockResolvedValue({
      id: 5,
      artist: 'A',
      name: 'One',
      status: TrackStatusEnum.New,
      playlist,
    });
    // Les @Param Express sont des strings au runtime malgré le type number.
    await service.retry('5' as any);
    expect(youtube.clearCancelled).toHaveBeenCalledWith(5);
  });

  it('createMany skips tracks already in DB for the same playlist (normalized keys)', async () => {
    const { service, repository, queue } = makeService();
    // Déjà en DB : accent/casse différents mais même titre.
    repository.find.mockResolvedValue([
      { id: 1, artist: 'Beyoncé', name: 'Halo!', spotifyUri: undefined },
    ]);
    const saved = await service.createMany(
      [
        { artist: 'beyonce', name: 'halo', spotifyUri: 'spotify:track:X1' },
        { artist: 'A', name: 'New Song', spotifyUri: 'spotify:track:X2' },
      ] as any,
      playlist,
    );
    expect(saved.length).toBe(1);
    expect(saved[0].name).toBe('New Song');
    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    expect(queue.addBulk.mock.calls[0][0].length).toBe(1);
  });

  it('createMany matches legacy rows without uri via the text key', async () => {
    const { service, repository } = makeService();
    repository.find.mockResolvedValue([
      { id: 1, artist: 'AC/DC', name: 'T.N.T.', spotifyUri: undefined },
    ]);
    const saved = await service.createMany(
      [{ artist: 'ACDC', name: 'TNT', spotifyUri: 'spotify:track:X3' }] as any,
      playlist,
    );
    expect(saved.length).toBe(0);
  });

  it('createMany keeps going when the DB dedup check fails', async () => {
    const { service, repository } = makeService();
    repository.find.mockRejectedValue(new Error('db down'));
    const saved = await service.createMany(
      [{ artist: 'A', name: 'One' }] as any,
      playlist,
    );
    expect(saved.length).toBe(1);
  });

  it('recoverInterruptedTracks re-enqueues stuck tracks (search or download)', async () => {
    const { service, repository, queue } = makeService();
    repository.find.mockResolvedValue([
      {
        id: 1,
        artist: 'A',
        name: 'One',
        status: TrackStatusEnum.Downloading,
        youtubeUrl: 'https://youtu.be/x',
      },
      { id: 2, artist: 'A', name: 'Two', status: TrackStatusEnum.Searching },
    ]);
    const count = await service.recoverInterruptedTracks();
    expect(count).toBe(2);
    // queue.add(name, data, opts) -> jobId dans le 3e argument
    const jobIds = queue.add.mock.calls.map((c: any[]) => c[2]?.jobId);
    expect(jobIds).toContain('dl-1');
    expect(jobIds).toContain('id-2');
    const updatedIds = repository.update.mock.calls.map((c: any[]) => c[0]);
    expect(updatedIds).toContain(1);
    expect(updatedIds).toContain(2);
  });

  it('recoverInterruptedTracks returns 0 when nothing is stuck', async () => {
    const { service, repository } = makeService();
    repository.find.mockResolvedValue([]);
    expect(await service.recoverInterruptedTracks()).toBe(0);
  });
});

describe('track dedup keys', () => {
  it('normalizes accents, case, punctuation and spaces', () => {
    expect(normalizeTrackText('Beyoncé — Halo! (Live)')).toBe(
      'beyoncehalolive',
    );
    expect(normalizeTrackText('  BEYONCE   halo ')).toBe('beyoncehalo');
    expect(normalizeTrackText('AC/DC')).toBe('acdc');
    expect(normalizeTrackText('T.N.T.')).toBe('tnt');
  });

  it('prefers the immutable Spotify uri when present', () => {
    expect(
      trackDedupKeys({ artist: 'A', name: 'B', spotifyUri: 'spotify:track:X' }),
    ).toEqual(['uri:spotify:track:x', 't:a|b']);
  });

  it('detects the same track via any shared key (uri or text)', () => {
    expect(
      isSameTrack(
        { artist: 'Beyoncé', name: 'Halo', spotifyUri: 'spotify:track:X' },
        { artist: 'beyonce', name: 'halo' },
      ),
    ).toBe(true);
    expect(
      isSameTrack({ artist: 'A', name: 'B' }, { artist: 'C', name: 'D' }),
    ).toBe(false);
    expect(isSameTrack(null, null)).toBe(false);
  });
});
