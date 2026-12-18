import { PlaylistService } from './playlist.service';
import { NotFoundException } from '@nestjs/common';

function makeService() {
  const repository: any = {
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    findOneBy: jest.fn(async () => null),
    save: jest.fn(async (p: any) => ({ id: 77, createdAt: Date.now(), ...p })),
    update: jest.fn(async () => {}),
    delete: jest.fn(async () => {}),
    create: (o: any) => o,
  };
  const trackService: any = {
    createMany: jest.fn(async () => [{ id: 1 }]),
    getAllByPlaylist: jest.fn(async () => []),
    retry: jest.fn(async () => {}),
  };
  const utils: any = {
    getPlaylistFolderPath: (n: string) => `/downloads/${n}`,
  };
  const spotify: any = {
    getPlaylistDetail: jest.fn(async () => ({
      name: 'Ma playlist',
      tracks: [
        {
          artist: 'A',
          name: 'One',
          previewUrl: '',
          uri: 'spotify:track:X1',
          duration: 1000,
        },
      ],
    })),
  };
  const service = new PlaylistService(repository, trackService, utils, spotify);
  return { service, repository, trackService, spotify };
}

describe('PlaylistService — anti-doublons', () => {
  it('reuses an existing playlist with the same URL + clientId instead of duplicating it', async () => {
    const { service, repository, trackService, spotify } = makeService();
    repository.find.mockResolvedValue([
      {
        id: 42,
        spotifyUrl: 'https://open.spotify.com/playlist/ABC',
        clientId: 'client-1',
      },
    ]);
    await service.create({
      spotifyUrl: 'https://open.spotify.com/playlist/ABC',
      clientId: 'client-1',
    } as any);
    // Aucune nouvelle playlist sauvegardée…
    expect(repository.save).not.toHaveBeenCalled();
    // …la playlist existante est resynchronisée (fetch Spotify + titres manquants).
    expect(spotify.getPlaylistDetail).toHaveBeenCalledTimes(1);
    expect(trackService.createMany).toHaveBeenCalledTimes(1);
    expect(trackService.createMany.mock.calls[0][1].id).toBe(42);
    expect(repository.update.mock.calls[0][1].name).toBe('Ma playlist');
  });

  it('does not hijack another client playlist with the same URL', async () => {
    const { service, repository, trackService } = makeService();
    repository.find.mockResolvedValue([
      {
        id: 42,
        spotifyUrl: 'https://open.spotify.com/playlist/ABC',
        clientId: 'other-client',
      },
    ]);
    await service.create({
      spotifyUrl: 'https://open.spotify.com/playlist/ABC',
      clientId: 'client-1',
    } as any);
    expect(repository.save).toHaveBeenCalled();
    expect(trackService.createMany.mock.calls[0][1].id).toBe(77);
  });

  it('creates as before when no duplicate exists', async () => {
    const { service, repository, trackService } = makeService();
    repository.find.mockResolvedValue([]);
    await service.create({
      spotifyUrl: 'https://open.spotify.com/playlist/ABC',
      clientId: 'client-1',
    } as any);
    expect(repository.save).toHaveBeenCalled();
    expect(trackService.createMany).toHaveBeenCalledTimes(1);
    // L'URI Spotify est propagée pour la dédup future.
    expect(trackService.createMany.mock.calls[0][0][0].spotifyUri).toBe(
      'spotify:track:X1',
    );
  });

  it('refresh keeps going when Spotify fetch fails and records the error', async () => {
    const { service, repository, spotify } = makeService();
    repository.find.mockResolvedValue([
      {
        id: 42,
        spotifyUrl: 'https://open.spotify.com/playlist/ABC',
        clientId: 'client-1',
      },
    ]);
    spotify.getPlaylistDetail.mockRejectedValue(new Error('429 quota'));
    await service.create({
      spotifyUrl: 'https://open.spotify.com/playlist/ABC',
      clientId: 'client-1',
    } as any);
    expect(repository.save).not.toHaveBeenCalled();
    expect(String(repository.update.mock.calls[0][1].error)).toContain('429');
  });

  it('retryFailedOfPlaylist retries only failed tracks and passes clientId', async () => {
    const { service, repository, trackService } = makeService();
    repository.findOneBy.mockResolvedValue({ id: 9, clientId: 'client-1' });
    trackService.getAllByPlaylist.mockResolvedValue([
      { id: 1, status: 5 }, // Error
      { id: 2, status: 4 }, // Completed -> ignoré
      { id: 3, status: 5 },
    ]);
    await service.retryFailedOfPlaylist(9, 'client-1');
    const retried = trackService.retry.mock.calls.map((c: any[]) => c[0]);
    expect(retried.indexOf(1)).toBeGreaterThanOrEqual(0);
    expect(retried.indexOf(3)).toBeGreaterThanOrEqual(0);
    expect(retried.indexOf(2)).toBe(-1);
    expect(trackService.retry.mock.calls[0][1]).toBe('client-1');
  });

  it('assertOwner rejects a playlist from another client', async () => {
    const { service, repository } = makeService();
    repository.findOneBy.mockResolvedValue({ id: 9, clientId: 'someone-else' });
    let rejected = false;
    try {
      await service.assertOwner(9, 'client-1');
    } catch (err) {
      rejected = err instanceof NotFoundException;
    }
    expect(rejected).toBe(true);
  });
});
