import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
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
vi.mock('./modules/share/share.service', () => ({
  ShareService: class {
    create() {
      return { code: 'abc' };
    }
    findByCode(code: string) {
      const payload = { title: 'Song', artist: 'Artist' };
      return { code, type: 'TRACK', payload, expiresAt: new Date() };
    }
  },
}));

const PROXY = '172.18.0.5';
const VISITOR = '203.0.113.7';
const OTHER_VISITOR = '203.0.113.8';
const CREATE_LIMIT = 10;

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
  const payload = {
    type: 'TRACK',
    payload: { title: 'Song', artist: 'Artist', ytId: 'abcdefghijk' },
  };
  return app.inject({
    method,
    url,
    headers,
    remoteAddress,
    ...(method === 'POST' && { payload }),
  });
}

const from = (ip: string) => ({ 'cf-connecting-ip': ip });

async function createShare(headers: Record<string, string>, remoteAddress?: string) {
  return (await send('POST', '/api/share', headers, remoteAddress)).statusCode;
}

/** Sends one create past the limit, with headers that may differ per request. */
async function createPastLimit(
  headersFor: (i: number) => Record<string, string>,
  remoteAddress?: string
) {
  const statuses: number[] = [];
  for (let i = 0; i <= CREATE_LIMIT; i++) {
    statuses.push(await createShare(headersFor(i), remoteAddress));
  }
  return statuses;
}

const LIMITED = [...Array<number>(CREATE_LIMIT).fill(201), 429];

describe('route limits', () => {
  // The YouTube routes answer 401 here: their throttler runs before the key check.
  it.each<[Method, string, number, number]>([
    ['POST', '/api/share', 10, 201],
    ['GET', '/api/share/abc', 60, 200],
    ['GET', '/s/abc', 60, 200],
    ['POST', '/api/youtube/playlist', 5, 401],
    ['GET', '/api/youtube/audio/abcdefghijk', 120, 401],
  ])('%s %s answers 429 after %i requests, per visitor', async (method, url, limit, allowed) => {
    for (let i = 0; i < limit; i++) {
      expect((await send(method, url, from(VISITOR))).statusCode).toBe(allowed);
    }
    const refused = await send(method, url, from(VISITOR));
    expect(refused.statusCode).toBe(429);
    expect(refused.json().message).toBe('Too many requests. Try again in a minute.');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

    expect((await send(method, url, from(OTHER_VISITOR))).statusCode).toBe(allowed);
  });

  it('leaves the health check unthrottled', async () => {
    const health = await send('GET', '/api/health', from(VISITOR));
    expect(health.statusCode).toBe(200);
    expect(health.headers).not.toHaveProperty('x-ratelimit-limit');
  });
});

describe('who a request counts for', () => {
  it('ignores a made up x-forwarded-for behind the proxy', async () => {
    const statuses = await createPastLimit(i => ({
      ...from(VISITOR),
      'x-forwarded-for': `198.51.100.${i}`,
    }));
    expect(statuses).toEqual(LIMITED);
  });

  it('ignores proxy headers from a peer that is not a trusted proxy', async () => {
    const spoofed = (i: number) => ({
      ...from(`198.51.100.${i}`),
      'x-forwarded-for': `198.51.100.${i}`,
    });
    expect(await createPastLimit(spoofed, VISITOR)).toEqual(LIMITED);
    expect(await createShare({}, OTHER_VISITOR)).toBe(201);
  });

  it('counts requests without one valid visitor address for the proxy itself', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const unusable = [{}, from(''), from('nonsense'), from('198.51.100.1, 198.51.100.2')];
    const statuses = await createPastLimit(i => ({
      ...unusable[i % unusable.length],
      'x-forwarded-for': `198.51.100.${i}`,
    }));
    expect(statuses).toEqual(LIMITED);
    expect(await createShare(from(VISITOR))).toBe(201);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('counts an ipv6 visitor by /64', async () => {
    expect(await createPastLimit(i => from(`2001:db8:0:1::${i + 1}`))).toEqual(LIMITED);
    expect(await createShare(from('2001:db8:0:2::1'))).toBe(201);
  });

  it.each(['10.0.1.5', '192.168.16.5', '::ffff:172.18.0.5', 'fd00::5'])(
    'trusts a proxy at %s',
    async proxy => {
      expect(await createPastLimit(() => from(VISITOR), proxy)).toEqual(LIMITED);
      expect(await createShare(from(OTHER_VISITOR), proxy)).toBe(201);
    }
  );
});
