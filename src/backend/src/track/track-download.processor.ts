import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { TrackService } from './track.service';
import { TrackEntity } from './track.entity';
import {
  EnvironmentEnum,
  parseNonNegativeInt,
  parsePositiveInt,
} from '../environmentEnum';

const concurrency = parsePositiveInt(
  process.env[EnvironmentEnum.DOWNLOAD_CONCURRENCY],
  1,
);
const delayMs = parseNonNegativeInt(
  process.env[EnvironmentEnum.DOWNLOAD_DELAY_MS],
  0,
);

@Processor('track-download-processor', { concurrency })
export class TrackDownloadProcessor extends WorkerHost {
  constructor(private readonly trackService: TrackService) {
    super();
  }

  async process(job: Job<TrackEntity, void, string>): Promise<void> {
    await this.trackService.downloadFromYoutube(job.data);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
