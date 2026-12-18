export enum EnvironmentEnum {
  DB_PATH = 'DB_PATH',
  FE_PATH = 'FE_PATH',
  DOWNLOADS_PATH = 'DOWNLOADS_PATH',
  FORMAT = 'FORMAT',
  REDIS_PORT = 'REDIS_PORT',
  REDIS_HOST = 'REDIS_HOST',
  REDIS_RUN = 'REDIS_RUN',
  SEARCH_CONCURRENCY = 'SEARCH_CONCURRENCY',
  DOWNLOAD_CONCURRENCY = 'DOWNLOAD_CONCURRENCY',
  SEARCH_DELAY_MS = 'SEARCH_DELAY_MS',
  DOWNLOAD_DELAY_MS = 'DOWNLOAD_DELAY_MS',
  SEARCH_TIMEOUT_MS = 'SEARCH_TIMEOUT_MS',
  YTDLP_TIMEOUT_MS = 'YTDLP_TIMEOUT_MS',
  YT_DLP_PATH = 'YT_DLP_PATH',
  YT_DLP_EXTRA_ARGS = 'YT_DLP_EXTRA_ARGS',
  YTDLP_JS_RUNTIME = 'YTDLP_JS_RUNTIME',
  YTDLP_REMOTE_COMPONENTS = 'YTDLP_REMOTE_COMPONENTS',
  SEARCH_ENGINE = 'SEARCH_ENGINE',
  ALLOW_DUPLICATES = 'ALLOW_DUPLICATES',
  API_TOKEN = 'API_TOKEN',
}

export function parsePositiveInt(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseNonNegativeInt(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
