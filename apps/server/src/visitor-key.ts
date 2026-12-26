import { BlockList, isIP } from 'node:net';
import { normalizeIp } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';

// The reverse proxy reaches this container over a private Docker network.
const trustedProxies = new BlockList();
trustedProxies.addSubnet('10.0.0.0', 8, 'ipv4');
trustedProxies.addSubnet('172.16.0.0', 12, 'ipv4');
trustedProxies.addSubnet('192.168.0.0', 16, 'ipv4');
trustedProxies.addSubnet('fc00::', 7, 'ipv6');

function isTrustedProxy(address: string): boolean {
  const version = isIP(address);
  return version !== 0 && trustedProxies.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

/**
 * The address rate limits count by, with an IPv6 visitor reduced to their /64.
 *
 * Cloudflare overwrites `cf-connecting-ip`, so behind our proxy it is the
 * visitor. `x-forwarded-for` is never read: a visitor can put anything in it.
 * Without a usable header the direct peer counts, so requests share a limit
 * rather than escape it.
 */
export function visitorKey(request: Pick<FastifyRequest, 'headers' | 'socket'>): string {
  const peer = request.socket.remoteAddress ?? '';
  const visitor = request.headers['cf-connecting-ip'];
  const believed = typeof visitor === 'string' && isIP(visitor) !== 0 && isTrustedProxy(peer);
  return normalizeIp(believed ? visitor : peer);
}
