import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { TrackService } from './track.service';
import { createReadStream, existsSync } from 'fs';
import type { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { TrackEntity } from './track.entity';

@Controller('track')
export class TrackController {
  constructor(
    private readonly service: TrackService,
    private readonly configService: ConfigService,
  ) {}

  @Get('playlist/:id')
  getAllByPlaylist(@Param('id') playlistId: number): Promise<TrackEntity[]> {
    return this.service.getAllByPlaylist(playlistId);
  }

  @Get('download/:id')
  async getFile(
    @Res({ passthrough: true }) res: Response,
    @Param('id') id: number,
  ): Promise<StreamableFile> {
    const track = await this.service.get(id);
    if (!track) {
      throw new NotFoundException(`Track with id ${id} not found`);
    }
    const siblings = track.playlist
      ? await this.service.getAllByPlaylist(track.playlist.id)
      : undefined;
    const filePath = this.service.getFolderName(
      track,
      track.playlist,
      siblings,
    );
    if (!existsSync(filePath)) {
      throw new NotFoundException(`File not found: ${filePath}`);
    }
    const fileName = this.service.getTrackFileName(
      track,
      this.service.getDuplicateIndex(track, siblings),
    );
    const readStream = createReadStream(filePath);
    const ext = fileName.split('.').pop()?.toLowerCase();
    const contentTypes: Record<string, string> = {
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      ogg: 'audio/ogg',
      opus: 'audio/ogg',
      flac: 'audio/flac',
      wav: 'audio/wav',
    };
    res.set({
      'Content-Type': contentTypes[ext ?? ''] ?? 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    });
    return new StreamableFile(readStream);
  }

  @Delete(':id')
  remove(@Param('id') id: number): Promise<void> {
    return this.service.remove(id);
  }

  @Get('retry/:id')
  retry(@Param('id') id: number): Promise<void> {
    return this.service.retry(Number(id));
  }

  @Post('playlist/:id/cancel')
  cancelPlaylist(
    @Param('id') playlistId: number,
  ): Promise<{ cancelled: number }> {
    return this.service.cancelPlaylist(Number(playlistId));
  }
}
