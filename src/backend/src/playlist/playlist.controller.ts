import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { PlaylistService } from './playlist.service';
import { PlaylistEntity } from './playlist.entity';
import { normalizeClientId } from '../shared/client-id';

@Controller('playlist')
export class PlaylistController {
  constructor(private readonly service: PlaylistService) {}

  @Get()
  getAll(
    @Headers('x-client-id') rawClientId?: string,
  ): Promise<PlaylistEntity[]> {
    const clientId = normalizeClientId(rawClientId);
    return this.service.findAll({}, clientId ? { clientId } : undefined);
  }

  @Post()
  async create(
    @Body() playlist: PlaylistEntity,
    @Headers('x-client-id') rawClientId?: string,
  ): Promise<void> {
    const clientId = normalizeClientId(rawClientId);
    await this.service.create({ ...playlist, clientId });
  }

  @Put(':id')
  update(
    @Param('id') id: number,
    @Body() playlist: Partial<PlaylistEntity>,
    @Headers('x-client-id') rawClientId?: string,
  ): Promise<void> {
    // Le clientId ne peut pas être changé par le body : il vient des headers.
    const safeBody = { ...playlist } as Partial<PlaylistEntity>;
    delete safeBody.clientId;
    return this.service.update(
      Number(id),
      safeBody,
      normalizeClientId(rawClientId),
    );
  }

  @Delete(':id')
  remove(
    @Param('id') id: number,
    @Headers('x-client-id') rawClientId?: string,
  ): Promise<void> {
    return this.service.remove(Number(id), normalizeClientId(rawClientId));
  }

  @Get('retry/:id')
  retryFailedOfPlaylist(
    @Param('id') id: number,
    @Headers('x-client-id') rawClientId?: string,
  ): Promise<void> {
    return this.service.retryFailedOfPlaylist(
      Number(id),
      normalizeClientId(rawClientId),
    );
  }
}
