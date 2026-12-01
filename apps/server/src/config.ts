import path from 'node:path';
import { z } from 'zod';

export const MiB = 1024 * 1024;
const positiveInteger = (fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(
    (v) => (v === undefined ? fallback : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v),
    z.number().int().positive().max(max),
  );
const EnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  PORT: positiveInteger(8787, 65535),
  BIND_HOST: z.enum(['127.0.0.1', '0.0.0.0', '::1', '::']).default('0.0.0.0'),
  DATA_DIR: z.string().min(1).default('/data'),
  APP_ORIGIN: z.string().min(1),
  PROGRESS_SYNC_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9._~+/=-]{32,480}$/)
    .or(z.literal(''))
    .optional(),
  APP_PASSWORD: z.string().default(''),
  SESSION_SECRET: z.string().default(''),
  MIMO_API_KEY: z.string().trim().default(''),
  MAX_UPLOAD_MB: positiveInteger(300, 4096),
  ZIP_MAX_ENTRIES: positiveInteger(10000, 1_000_000),
  ZIP_MAX_TOTAL_UNCOMPRESSED_MB: positiveInteger(512, 8192),
  ZIP_MAX_ENTRY_MB: positiveInteger(64, 1024),
  ZIP_MAX_XML_MB: positiveInteger(8, 64),
  COVER_MAX_INPUT_PIXELS: positiveInteger(16_000_000, 100_000_000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});
export interface Config {
  mode: 'production' | 'development' | 'test';
  port: number;
  bindHost: string;
  dataDir: string;
  origin: string;
  progressToken?: string;
  password: string;
  sessionSecret: string;
  mimoApiKey: string | null;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  maxUploadBytes: number;
  zipMaxEntries: number;
  zipMaxTotalBytes: number;
  zipMaxEntryBytes: number;
  zipMaxXmlBytes: number;
  coverMaxInputPixels: number;
  uploadTimeoutMs: number;
  uploadIdleTimeoutMs: number;
  validationTimeoutMs: number;
}
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success)
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const v = parsed.data;
  let origin: URL;
  try {
    origin = new URL(v.APP_ORIGIN);
  } catch {
    throw new Error('APP_ORIGIN must be an absolute origin');
  }
  if (
    !/^https?:\/\/[^/?#]+$/i.test(v.APP_ORIGIN) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error('APP_ORIGIN must contain only scheme, host and optional port');
  }
  if (
    origin.protocol !== 'https:' &&
    !(v.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
  ) {
    throw new Error('APP_ORIGIN requires HTTPS; development HTTP is limited to loopback');
  }
  if (
    v.APP_PASSWORD &&
    (Buffer.byteLength(v.SESSION_SECRET) < 32 ||
      new Set(v.SESSION_SECRET).size < 8 ||
      /replace|change.?me|example|placeholder|your.?secret/i.test(v.SESSION_SECRET))
  ) {
    throw new Error(
      'SESSION_SECRET must be a random value of at least 32 bytes when authentication is enabled',
    );
  }
  if (
    v.ZIP_MAX_XML_MB > v.ZIP_MAX_ENTRY_MB ||
    v.ZIP_MAX_ENTRY_MB > v.ZIP_MAX_TOTAL_UNCOMPRESSED_MB
  ) {
    throw new Error('ZIP budgets must satisfy XML <= entry <= total');
  }
  return {
    mode: v.NODE_ENV,
    port: v.PORT,
    bindHost: v.BIND_HOST,
    dataDir: path.resolve(v.DATA_DIR),
    origin: origin.origin,
    ...(v.PROGRESS_SYNC_TOKEN ? { progressToken: v.PROGRESS_SYNC_TOKEN } : {}),
    password: v.APP_PASSWORD,
    sessionSecret: v.SESSION_SECRET,
    mimoApiKey: v.MIMO_API_KEY || null,
    logLevel: v.LOG_LEVEL,
    maxUploadBytes: v.MAX_UPLOAD_MB * MiB,
    zipMaxEntries: v.ZIP_MAX_ENTRIES,
    zipMaxTotalBytes: v.ZIP_MAX_TOTAL_UNCOMPRESSED_MB * MiB,
    zipMaxEntryBytes: v.ZIP_MAX_ENTRY_MB * MiB,
    zipMaxXmlBytes: v.ZIP_MAX_XML_MB * MiB,
    coverMaxInputPixels: v.COVER_MAX_INPUT_PIXELS,
    uploadTimeoutMs: 600_000,
    uploadIdleTimeoutMs: 30_000,
    validationTimeoutMs: 60_000,
  };
}
