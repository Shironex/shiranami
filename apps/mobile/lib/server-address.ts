import { DEV_API_URL, normalizeHttpUrl } from '@/lib/env';
import { isPrivateLanHost } from '@/lib/sync-client';

/** What the server address, typed or saved, means for this build. */

/**
 * Older versions defaulted to localhost, so an upgraded phone may still carry
 * it. In a release build that value counts as no server.
 */
export function isDroppedDefault(value: string, dev: boolean = __DEV__): boolean {
  return !dev && normalizeHttpUrl(value)?.toLowerCase() === DEV_API_URL;
}

/** The address requests go to, or an empty string when there is none. */
export function serverAddress(value: string): string {
  return isDroppedDefault(value) ? '' : (normalizeHttpUrl(value) ?? '');
}

function hostOf(url: string): string {
  const authority = url.replace(/^https?:\/\//i, '').split(/[/?#\\]/)[0];
  const host = authority.slice(authority.lastIndexOf('@') + 1).toLowerCase();
  if (host.startsWith('[')) return host.slice(1, host.indexOf(']'));
  return host.replace(/:\d*$/, '').replace(/\.$/, '');
}

function isLocalHost(host: string): boolean {
  // IPv6: loopback, unique local (fc00::/7) and link-local (fe80::/10).
  if (host.includes(':'))
    return host === '::1' || /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  // A bare name such as `nas` only resolves on the local network. A bare
  // number is an IP address written short, so it does not count.
  if (!host.includes('.')) return !/^(0x[0-9a-f]+|\d+)$/.test(host);
  if (/\.(local|localhost|home\.arpa)$/.test(host)) return true;
  if (isPrivateLanHost(host)) return true;
  // Loopback, and 100.64.0.0/10 (carrier NAT, which Tailscale uses).
  return (
    /^127(\.\d{1,3}){3}$/.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2}$/.test(host)
  );
}

/** True for plain http to a host outside the local network: readable on the way. */
export function isPublicCleartext(url: string): boolean {
  return /^http:\/\//i.test(url) && !isLocalHost(hostOf(url));
}
