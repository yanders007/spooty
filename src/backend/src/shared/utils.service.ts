import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolve } from 'path';
import { EnvironmentEnum } from '../environmentEnum';
import { DEFAULT_ENV, resolveBackendPath } from './paths';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

@Injectable()
export class UtilsService {
  constructor(private readonly configService: ConfigService) {}

  getAudioFormat(): string {
    const raw =
      this.configService.get<string>(EnvironmentEnum.FORMAT) ||
      DEFAULT_ENV.FORMAT;
    const format = raw.trim().toLowerCase().replace(/^\./, '');
    return format || DEFAULT_ENV.FORMAT;
  }

  getDownloadsRoot(): string {
    return resolveBackendPath(
      this.configService.get<string>(EnvironmentEnum.DOWNLOADS_PATH),
      DEFAULT_ENV.DOWNLOADS_PATH,
    );
  }

  getPlaylistFolderPath(name: string): string {
    return resolve(
      this.getDownloadsRoot(),
      this.stripFileIllegalChars(name) || 'default',
    );
  }

  stripFileIllegalChars(text: string): string {
    const cleaned = (text ?? '')
      .replace(/[/\\?%*:|"<>]/g, '-')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 180)
      .trim();
    if (!cleaned) return '';
    return WINDOWS_RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
  }
}
