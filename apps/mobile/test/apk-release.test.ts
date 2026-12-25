import * as Linking from 'expo-linking';
import {
  compareVersions,
  fetchLatestApk,
  latestApk,
  openReleasePage,
  toApkRelease,
} from '@/lib/apk-release';

jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => true) }));

const page = (tag: string) => `https://github.com/Shironex/shiranami/releases/tag/${tag}`;

function release(tag: string, assets: string[], extra: object = {}) {
  return { html_url: page(tag), assets: assets.map(name => ({ name })), ...extra };
}

describe('latestApk', () => {
  it('reads the version from the APK name, past releases without one', () => {
    expect(
      latestApk([
        release('v2.3.0', ['Shiranami_2.3.0_x64-setup.exe']),
        release('v2.2.0', ['latest.json', 'Shiranami-0.2.0-android.apk']),
      ])
    ).toEqual({ version: '0.2.0', url: page('v2.2.0') });
  });

  it('takes the highest version by number, including mobile tags and ABI suffixes', () => {
    expect(
      latestApk([
        release('v2.3.0', ['Shiranami-0.9.0-android.apk']),
        release('mobile-v0.10.0', ['Shiranami-0.10.0-android-arm64-v8a.apk']),
      ])
    ).toEqual({ version: '0.10.0', url: page('mobile-v0.10.0') });
  });

  it('skips drafts, prereleases, other files and pages outside the repository', () => {
    const apk = ['Shiranami-9.0.0-android.apk'];
    expect(
      latestApk([
        release('a', apk, { draft: true }),
        release('b', apk, { prerelease: true }),
        release('c', ['Shiranami-9.0.0-android.apk.sig', 'Other-9.0.0-android.apk']),
        { html_url: 'https://example.com/releases/tag/d', assets: [{ name: apk[0] }] },
      ])
    ).toBeNull();
  });
});

describe('compareVersions', () => {
  it('compares numeric parts', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.2.1')).toBeLessThan(0);
  });
});

describe('release page URL', () => {
  it.each([
    'http://github.com/Shironex/shiranami/releases/tag/v1',
    'https://github.com.evil.com/Shironex/shiranami/releases/tag/v1',
    'https://github.com@evil.com/Shironex/shiranami/releases/tag/v1',
    'https://github.com/Someone/shiranami/releases/tag/v1',
    'https://github.com/Shironex/shiranami/releases/tag/v1/../../../x',
    'intent://github.com/Shironex/shiranami/releases/tag/v1',
  ])('never opens %s', url => {
    expect(toApkRelease({ version: '1.0.0', url })).toBeNull();
    openReleasePage({ version: '1.0.0', url });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('opens a release page of this repository', () => {
    openReleasePage({ version: '1.0.0', url: page('v2.2.0') });
    expect(Linking.openURL).toHaveBeenCalledWith(page('v2.2.0'));
  });
});

describe('fetchLatestApk', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('asks GitHub with no key and no data about the user', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
    await expect(fetchLatestApk()).resolves.toBeNull();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/Shironex/shiranami/releases?per_page=100');
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json' });
    expect(init.credentials).toBe('omit');
  });

  it('fails on an error answer', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    await expect(fetchLatestApk()).rejects.toThrow('403');
  });
});
