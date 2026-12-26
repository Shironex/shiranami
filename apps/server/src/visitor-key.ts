import { BlockList, isIP } from 'node:net';
import { Logger } from '@nestjs/common';
import { normalizeIp } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';

const logger = new Logger('RateLimit');
let warned = false;

// The reverse proxy reaches this container over a private Docker network. Any
// private peer is believed, so the tunnel must stay the only way in: never
// publish the container's port.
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
  if (!isTrustedProxy(peer)) return normalizeIp(peer);
  if (typeof visitor === 'string' && isIP(visitor) !== 0) return normalizeIp(visitor);

  if (!warned) {
    warned = true;
    logger.warn('The proxy sent no usable cf-connecting-ip, so its visitors share one rate limit');
  }
  return normalizeIp(peer);
}
