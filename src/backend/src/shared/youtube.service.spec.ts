jest.mock('yt-search', () => jest.fn());

import * as yts from 'yt-search';
import {
  YoutubeService,
  splitArgs,
  DownloadCancelledError,
  isDownloadCancelled,
} from './youtube.service';

const ytsMock = yts as unknown as jest.Mock;

function makeService(env: Record<string, string | undefined> = {}) {
  const config: any = {
    get: (key: string) => env[key] ?? (process.env as any)[key],
  };
  const utils: any = { getAudioFormat: () => 'mp3' };
  return new YoutubeService(config, utils);
}

describe('YoutubeService', () => {
  beforeEach(() => {
    ytsMock.mockReset();
    delete process.env.SEARCH_ENGINE;
  });

  it('splitArgs respects quotes', () => {
    expect(splitArgs('--foo "bar baz" --x=1')).toEqual([
      '--foo',
      'bar baz',
      '--x=1',
    ]);
    expect(splitArgs("a 'b c' d")).toEqual(['a', 'b c', 'd']);
    expect(splitArgs('')).toEqual([]);
    expect(splitArgs(undefined)).toEqual([]);
  });

  it('findOnYoutubeOne picks the official video over karaoke/loop versions', async () => {
    ytsMock.mockResolvedValue({
      videos: [
        {
          title: 'Blinding Lights (Karaoke Version)',
          author: { name: 'Karaoke Hits' },
          seconds: 200,
          url: 'https://youtube.com/watch?v=karaoke1',
        },
        {
          title: 'The Weeknd - Blinding Lights (10 Hours Loop)',
          author: { name: 'Loop Channel' },
          seconds: 36000,
          url: 'https://youtube.com/watch?v=loop00001',
        },
        {
          title: 'The Weeknd - Blinding Lights (Official Video)',
          author: { name: 'TheWeekndVEVO' },
          seconds: 202,
          url: 'https://youtube.com/watch?v=official1',
        },
      ],
    });
    const service = makeService();
    const url = await service.findOnYoutubeOne(
      'The Weeknd',
      'Blinding Lights',
      200_040,
    );
    expect(url).toBe('https://youtube.com/watch?v=official1');
  });

  it('findOnYoutubeOne throws when there is no candidate', async () => {
    ytsMock.mockResolvedValue({ videos: [] });
    const service = makeService();
    let error: any;
    try {
      await service.findOnYoutubeOne('Nobody', 'Nothing');
    } catch (e) {
      error = e;
    }
    expect(error?.message).toContain('No YouTube video found');
  });

  it('downloadAndFormat rejects with DownloadCancelledError when cancelled', async () => {
    const service = makeService();
    service.cancelDownload(42);
    const track: any = {
      id: 42,
      artist: 'A',
      name: 'B',
      youtubeUrl: 'https://youtube.com/watch?v=xxx',
    };
    let error: any;
    try {
      await service.downloadAndFormat(track, '/tmp/should-not-exist.mp3');
    } catch (e) {
      error = e;
    }
    expect(error instanceof DownloadCancelledError).toBe(true);
    expect(isDownloadCancelled(new DownloadCancelledError())).toBe(true);
    expect(isDownloadCancelled(new Error('boom'))).toBe(false);
  });

  it('cancelled set is keyed by numeric id even if callers pass strings', async () => {
    const service = makeService();
    service.cancelDownload(42);
    expect(service.isCancelled(42)).toBe(true);
    expect(service.isCancelled('42' as any)).toBe(true);
    service.clearCancelled('42' as any);
    expect(service.isCancelled(42)).toBe(false);
  });

  it('buildSearchQueries normalizes NBSP and creates simplified fallback without feat/with', () => {
    const service = makeService();
    const queries = service.buildSearchQueries(
      'Baby Keem,\u00A0Kendrick Lamar',
      'family ties (with Kendrick Lamar)',
    );
    expect(queries).toEqual([
      'Baby Keem, Kendrick Lamar - family ties (with Kendrick Lamar)',
      'Baby Keem - family ties',
    ]);

    const queries2 = service.buildSearchQueries(
      'Kendrick Lamar,\u00A0Zacari',
      'LOVE. FEAT. ZACARI.',
    );
    expect(queries2).toEqual([
      'Kendrick Lamar, Zacari - LOVE. FEAT. ZACARI.',
      'Kendrick Lamar - LOVE.',
    ]);
  });
});
