import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiTokenGuard } from './auth/api-token.guard';
import { AppController } from './app.controller';
import { ScheduleModule } from '@nestjs/schedule';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TrackEntity } from './track/track.entity';
import { TrackModule } from './track/track.module';
import { PlaylistModule } from './playlist/playlist.module';
import { PlaylistEntity } from './playlist/playlist.entity';
import { dirname, resolve } from 'path';
import { EnvironmentEnum, parsePositiveInt } from './environmentEnum';
import { BullModule } from '@nestjs/bullmq';
import {
  DEFAULT_ENV,
  ensureDirectoryExists,
  getBackendRoot,
  resolveBackendPath,
} from './shared/paths';

@Module({
  imports: [
    ConfigModule.forRoot({
      envFilePath: [
        resolve(getBackendRoot(), '.env'),
        resolve(process.cwd(), '.env'),
      ],
    }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => {
        const database = resolveBackendPath(
          configService.get<string>(EnvironmentEnum.DB_PATH),
          DEFAULT_ENV.DB_PATH,
        );
        // SQLite ne crée pas le dossier parent : sans ceci, premier run = crash.
        ensureDirectoryExists(dirname(database));
        return {
          type: 'sqlite',
          database,
          entities: [TrackEntity, PlaylistEntity],
          synchronize: true,
        } as any;
      },
      inject: [ConfigService],
    }),
    ServeStaticModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => [
        {
          rootPath: resolveBackendPath(
            configService.get<string>(EnvironmentEnum.FE_PATH),
            DEFAULT_ENV.FE_PATH,
          ),
          exclude: ['/api/(.*)'],
        },
      ],
      inject: [ConfigService],
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        defaultJobOptions: {
          removeOnComplete: true,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 3000,
          },
        },
        connection: {
          host:
            configService.get<string>(EnvironmentEnum.REDIS_HOST) ||
            DEFAULT_ENV.REDIS_HOST,
          port: parsePositiveInt(
            configService.get<string>(EnvironmentEnum.REDIS_PORT) ??
              process.env[EnvironmentEnum.REDIS_PORT],
            6379,
          ),
          // Requis par BullMQ v5 : sinon les commandes Redis se bloquent
          // indéfiniment après une reconnexion.
          maxRetriesPerRequest: null,
        },
      }),
      inject: [ConfigService],
    }),
    TrackModule,
    PlaylistModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: ApiTokenGuard }],
})
export class AppModule {}
