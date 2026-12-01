import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, isNull, lte, or } from 'drizzle-orm';
import type { AuthStatus, DeviceTokenLoginResponse } from '@cubereader/shared';
import type { Config } from '../config';
import type { DatabaseContext } from '../db/client';
import * as schema from '../db/schema';
import { AppError } from '../utils/errors';

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const DEVICE_TOKEN_MS = 180 * 24 * 60 * 60 * 1000;
const DEVICE_TOKEN_TOUCH_MS = 60 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ACTIVE_DEVICE_TOKENS = 50;
type Session = { createdAt: number; expiresAt: number };
const digest = (value: string) => createHash('sha256').update(value).digest();

export function extractBearerToken(header: string | undefined): string | undefined {
  if (!header || header.length > 512) return undefined;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i.exec(header.trim());
  return match?.[1];
}

export class AuthService {
  readonly cookieName: string;
  private sessions = new Map<string, Session>();
  private failures: { source: string; time: number }[] = [];
  constructor(
    private readonly config: Config,
    private readonly now: () => number = Date.now,
    private readonly db?: DatabaseContext,
  ) {
    this.cookieName = config.mode === 'production' ? '__Host-reader_session' : 'reader_session_dev';
  }
  private signature(id: string): string {
    return createHmac('sha256', this.config.sessionSecret).update(id).digest('base64url');
  }
  private sessionKey(token: string | undefined): string | null {
    if (!token || token.length > 256) return null;
    const [id, signature, extra] = token.split('.');
    if (!id || !signature || extra || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
    if (!timingSafeEqual(digest(signature), digest(this.signature(id)))) return null;
    return digest(id).toString('hex');
  }
  private verifyPassword(password: string, source: string): number {
    const now = this.now();
    this.failures = this.failures.filter((f) => now - f.time < WINDOW_MS);
    const perSource = this.failures.filter((f) => f.source === source);
    const blockedBy =
      this.failures.length >= 20 ? this.failures : perSource.length >= 5 ? perSource : null;
    if (blockedBy?.[0])
      throw new AppError(
        'AUTH_RATE_LIMITED',
        429,
        '尝试次数过多，请稍后再试',
        null,
        Math.max(1, Math.ceil((blockedBy[0].time + WINDOW_MS - now) / 1000)),
      );
    if (!timingSafeEqual(digest(password), digest(this.config.password))) {
      this.failures.push({ source, time: now });
      throw new AppError('AUTH_INVALID', 401, '密码不正确');
    }
    return now;
  }
  private bearerStatus(bearerToken?: string): AuthStatus | null {
    if (!bearerToken || !this.db || bearerToken.length > 256 || !bearerToken.startsWith('cr_'))
      return null;
    const hash = digest(bearerToken).toString('hex');
    const row = this.db.orm
      .select()
      .from(schema.deviceTokens)
      .where(eq(schema.deviceTokens.tokenHash, hash))
      .get();
    if (!row || row.revokedAt !== null) return null;
    const now = this.now();
    if (row.expiresAt <= now) return null;
    if (now - row.lastUsedAt >= DEVICE_TOKEN_TOUCH_MS) {
      try {
        this.db.orm
          .update(schema.deviceTokens)
          .set({ lastUsedAt: now })
          .where(eq(schema.deviceTokens.id, row.id))
          .run();
      } catch {
        // Read-only or busy database must not break an authenticated read.
      }
    }
    return { enabled: true, authenticated: true, expiresAt: row.expiresAt };
  }
  status(token?: string, bearerToken?: string): AuthStatus {
    if (!this.config.password) return { enabled: false, authenticated: true, expiresAt: null };
    const bearer = this.bearerStatus(bearerToken);
    if (bearer) return bearer;
    const key = this.sessionKey(token);
    const session = key ? this.sessions.get(key) : undefined;
    if (session && session.expiresAt > this.now())
      return { enabled: true, authenticated: true, expiresAt: session.expiresAt };
    if (key) this.sessions.delete(key);
    return { enabled: true, authenticated: false, expiresAt: null };
  }
  login(password: string, source: string): { token: string | null; status: AuthStatus } {
    if (!this.config.password) return { token: null, status: this.status() };
    const now = this.verifyPassword(password, source);
    for (const [key, session] of this.sessions)
      if (session.expiresAt <= now) this.sessions.delete(key);
    if (this.sessions.size >= 50) {
      const oldest = this.sessions.keys().next().value;
      if (oldest) this.sessions.delete(oldest);
    }
    const id = randomBytes(32).toString('base64url');
    const token = `${id}.${this.signature(id)}`;
    this.sessions.set(digest(id).toString('hex'), { createdAt: now, expiresAt: now + SESSION_MS });
    return { token, status: this.status(token) };
  }
  issueDeviceToken(
    password: string,
    deviceId: string,
    deviceName: string | undefined,
    source: string,
  ): DeviceTokenLoginResponse {
    if (!this.config.password)
      return { enabled: false, authenticated: true, token: null, tokenId: null, expiresAt: null };
    if (!this.db) throw new AppError('INTERNAL_ERROR', 500, '设备令牌存储不可用');
    const now = this.verifyPassword(password, source);
    const expiresAt = now + DEVICE_TOKEN_MS;
    const tokenId = randomUUID();
    const rawToken = `cr_${randomBytes(32).toString('base64url')}`;
    const tokenHash = digest(rawToken).toString('hex');
    const db = this.db;
    db.sqlite.transaction(() => {
      db.orm
        .delete(schema.deviceTokens)
        .where(
          or(lte(schema.deviceTokens.expiresAt, now), eq(schema.deviceTokens.deviceId, deviceId)),
        )
        .run();
      const active = db.orm
        .select({ id: schema.deviceTokens.id })
        .from(schema.deviceTokens)
        .where(isNull(schema.deviceTokens.revokedAt))
        .orderBy(asc(schema.deviceTokens.lastUsedAt))
        .all();
      const excess = active.length - (MAX_ACTIVE_DEVICE_TOKENS - 1);
      for (let i = 0; i < excess; i++) {
        db.orm.delete(schema.deviceTokens).where(eq(schema.deviceTokens.id, active[i]!.id)).run();
      }
      db.orm
        .insert(schema.devices)
        .values({ id: deviceId, name: deviceName ?? null, createdAt: now, lastSeenAt: now })
        .onConflictDoUpdate({
          target: schema.devices.id,
          set: { name: deviceName ?? null, lastSeenAt: now },
        })
        .run();
      db.orm
        .insert(schema.deviceTokens)
        .values({
          id: tokenId,
          tokenHash,
          deviceId,
          deviceName: deviceName ?? null,
          createdAt: now,
          lastUsedAt: now,
          expiresAt,
          revokedAt: null,
        })
        .run();
    })();
    return { enabled: true, authenticated: true, token: rawToken, tokenId, expiresAt };
  }
  revokeDeviceToken(bearerToken?: string): boolean {
    if (!bearerToken || !this.db || !bearerToken.startsWith('cr_')) return false;
    const hash = digest(bearerToken).toString('hex');
    const result = this.db.orm
      .update(schema.deviceTokens)
      .set({ revokedAt: this.now() })
      .where(and(eq(schema.deviceTokens.tokenHash, hash), isNull(schema.deviceTokens.revokedAt)))
      .run();
    return result.changes > 0;
  }
  logout(token?: string, bearerToken?: string): void {
    const key = this.sessionKey(token);
    if (key) this.sessions.delete(key);
    if (bearerToken) this.revokeDeviceToken(bearerToken);
  }
  cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.mode === 'production',
      sameSite: 'Strict' as const,
      path: '/',
      maxAge: SESSION_MS / 1000,
    };
  }
}
