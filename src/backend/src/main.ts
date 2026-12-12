import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import * as net from 'net';
import { dirname, resolve } from 'path';
import { execFile } from 'child_process';
import { EnvironmentEnum } from './environmentEnum';
import {
  DEFAULT_ENV,
  ensureDirectoryExists,
  getBackendRoot,
  resolveBackendPath,
} from './shared/paths';

// Charge le .env AVANT tout (ConfigModule ne tourne qu'après NestFactory.create,
// l'ancien contrôle process.env plantait donc dès qu'un .env local existait sans variables exportées).
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dotenv = require('dotenv');
  dotenv.config({ path: resolve(getBackendRoot(), '.env') });
  dotenv.config();
} catch {}

function waitForPort(port: number, timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolvePromise) => {
    const attempt = () => {
      const socket = net.connect({ port, host: '127.0.0.1' });
      socket.once('connect', () => {
        socket.end();
        resolvePromise(true);
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          resolvePromise(false);
        } else {
          setTimeout(attempt, 250);
        }
      });
    };
    attempt();
  });
}

async function bootstrap() {
  const downloadsPath = resolveBackendPath(
    process.env[EnvironmentEnum.DOWNLOADS_PATH],
    DEFAULT_ENV.DOWNLOADS_PATH,
  );
  const dbPath = resolveBackendPath(
    process.env[EnvironmentEnum.DB_PATH],
    DEFAULT_ENV.DB_PATH,
  );
  ensureDirectoryExists(downloadsPath);
  ensureDirectoryExists(dirname(dbPath));

  // Start Redis if explicitly enabled (only "true"/"1" triggers it)
  try {
    const redisRun = process.env[EnvironmentEnum.REDIS_RUN];
    if (redisRun === 'true' || redisRun === '1') {
      const redisPort = parseInt(
        process.env[EnvironmentEnum.REDIS_PORT] || '6379',
        10,
      );
      execFile('redis-server', [
        '--port',
        String(redisPort),
        '--daemonize',
        'yes',
        '--protected-mode',
        'no',
      ]);
      const ready = await waitForPort(redisPort);
      if (!ready) {
        console.warn(
          `Redis did not answer on port ${redisPort} after 10s, continuing anyway`,
        );
      }
    }
  } catch (e) {
    console.error('Unable to run redis server from app:', e);
  }

  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.enableCors();
  const port = parseInt(process.env.PORT || '3000', 10);
  await app.listen(port);
  console.log(`Spooty backend listening on port ${port}`);
}

bootstrap().catch((err) => {
  console.error('Failed to start Spooty backend:', err);
  process.exit(1);
});
