import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { timeoutSignal } from '@/lib/sync-client';

/**
 * The newest Android APK on GitHub releases. Desktop and mobile share one
 * release list and the tags carry desktop versions, so the mobile version is
 * read from the APK's file name and never from the tag.
 */
export interface ApkRelease {
  version: string;
  /** The release page, always under this repository on github.com. */
  url: string;
}

const RELEASES_API = 'https://api.github.com/repos/Shironex/shiranami/releases?per_page=100';
const REQUEST_TIMEOUT_MS = 15_000;

const VERSION = /^\d+(\.\d+)*$/;
/** `Shiranami-0.2.0-android.apk`, also with an ABI suffix such as `-arm64-v8a`. */
const APK_ASSET = /^Shiranami-(\d+(?:\.\d+)*)-android(?:-[a-z0-9_-]+)?\.apk$/i;
const RELEASE_PAGE = /^https:\/\/github\.com\/Shironex\/shiranami\/releases\/tag\/[\w.%+-]+$/;

/** The installed app's version. It is part of the runtime fingerprint, so an OTA update cannot change it. */
export function installedVersion(): string | null {
  return Constants.expoConfig?.version ?? null;
}

/** Positive when `a` is newer than `b`, comparing the numeric parts. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** Reads a stored or received value, dropping anything that is not a release of ours. */
export function toApkRelease(value: unknown): ApkRelease | null {
  const { version, url } = (value ?? {}) as Partial<Record<keyof ApkRelease, unknown>>;
  if (typeof version !== 'string' || !VERSION.test(version)) return null;
  if (typeof url !== 'string' || !RELEASE_PAGE.test(url)) return null;
  return { version, url };
}

interface GitHubRelease {
  draft?: boolean;
  prerelease?: boolean;
  html_url?: string;
  assets?: { name?: string }[];
}

/** The highest APK version in a releases answer, or null when none carries an APK. */
export function latestApk(releases: GitHubRelease[]): ApkRelease | null {
  let best: ApkRelease | null = null;
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    for (const asset of release.assets ?? []) {
      const version = APK_ASSET.exec(asset.name ?? '')?.[1];
      const found = toApkRelease({ version, url: release.html_url });
      if (found && (!best || compareVersions(found.version, best.version) > 0)) best = found;
    }
  }
  return best;
}

/** Asks GitHub without a key or any data about the user. Throws when it cannot. */
export async function fetchLatestApk(): Promise<ApkRelease | null> {
  const { signal, done } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      signal,
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const body: unknown = await res.json();
    if (!Array.isArray(body)) throw new Error('GitHub sent no release list');
    return latestApk(body as GitHubRelease[]);
  } finally {
    done();
  }
}

/** Opens the release page, and nothing that is not one. */
export function openReleasePage(release: ApkRelease): void {
  if (!toApkRelease(release)) return;
  // Without a browser there is nothing to do; the row and notice stay as they are.
  Linking.openURL(release.url).catch(() => undefined);
}
