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
  process.env[EnvironmentEnum.SEARCH_CONCURRENCY],
  2,
);
const delayMs = parseNonNegativeInt(
  process.env[EnvironmentEnum.SEARCH_DELAY_MS],
  300,
);

@Processor('track-search-processor', { concurrency })
export class TrackSearchProcessor extends WorkerHost {
  constructor(private readonly trackService: TrackService) {
    super();
  }

  async process(job: Job<TrackEntity, void, string>): Promise<void> {
    await this.trackService.findOnYoutube(job.data);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
