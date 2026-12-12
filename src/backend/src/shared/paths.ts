import * as fs from 'fs';
import { basename, dirname, isAbsolute, resolve } from 'path';

/**
 * Racine du backend, identique en dev (ts-node/nest start depuis src/)
 * et en prod (dist/backend).
 * - Compilé : ce fichier est dans dist/backend/shared -> racine = dist/backend
 * - ts-node : ce fichier est dans src/backend/src/shared -> racine = src/backend
 */
export function getBackendRoot(): string {
  const up1 = resolve(__dirname, '..');
  const up2 = resolve(__dirname, '..', '..');
  if (basename(up2) === 'backend' && basename(dirname(up2)) === 'src') {
    return up2;
  }
  return up1;
}

export const DEFAULT_ENV = {
  DB_PATH: './config/db.sqlite',
  FE_PATH: '../frontend/browser',
  DOWNLOADS_PATH: './downloads',
  FORMAT: 'mp3',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
} as const;

/** Résout un chemin configuré (relatif = relatif à la racine backend), avec repli par défaut. */
export function resolveBackendPath(
  value: string | undefined | null,
  fallback: string,
): string {
  const v = value?.trim() ? value.trim() : fallback;
  return isAbsolute(v) ? resolve(v) : resolve(getBackendRoot(), v);
}

export function ensureDirectoryExists(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
