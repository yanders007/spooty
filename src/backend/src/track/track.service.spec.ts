import { TrackService } from './track.service';
import { TrackStatusEnum } from './track.entity';

function makeService() {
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
  const service = new TrackService(repository, queue, queue, utils, youtube);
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
});
