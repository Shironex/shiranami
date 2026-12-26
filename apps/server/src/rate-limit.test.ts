import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';

// Read while AppModule is imported: production skips the pino-pretty worker.
vi.hoisted(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('LOG_LEVEL', 'silent');
});

vi.mock('./modules/prisma/prisma.service', () => ({ PrismaService: class {} }));
vi.mock('./modules/redis/redis.service', () => ({ RedisService: class {} }));
vi.mock('./modules/share/share.service', () => ({ ShareService: class {} }));

const PROXY = '172.18.0.5';
const VISITOR = '203.0.113.7';
const OTHER_VISITOR = '203.0.113.8';

let app: NestFastifyApplication;

beforeEach(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
    logger: false,
    abortOnError: false,
  });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterEach(() => app.close());

type Method = 'GET' | 'POST';

function send(method: Method, url: string, headers: Record<string, string>, remoteAddress = PROXY) {
  return app.inject({
    method,
    url,
    headers,
    remoteAddress,
  });
}

const from = (ip: string) => ({ 'cf-connecting-ip': ip });

describe('route limits', () => {
  // The YouTube routes answer 401 here: their throttler runs before the key check.
  it.each<[Method, string, number, number]>([
    ['POST', '/api/youtube/playlist', 5, 401],
    ['GET', '/api/youtube/audio/abcdefghijk', 120, 401],
  ])('%s %s answers 429 after %i requests, per visitor', async (method, url, limit, allowed) => {
    for (let i = 0; i < limit; i++) {
      expect((await send(method, url, from(VISITOR))).statusCode).toBe(allowed);
    }
    const refused = await send(method, url, from(VISITOR));
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

    expect((await send(method, url, from(OTHER_VISITOR))).statusCode).toBe(allowed);
  });

  it('leaves the health check unthrottled', async () => {
    const health = await send('GET', '/api/health', from(VISITOR));
    expect(health.statusCode).toBe(200);
    expect(health.headers).not.toHaveProperty('x-ratelimit-limit');
  });
});
