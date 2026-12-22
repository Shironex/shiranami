import { LICENSES } from '@/lib/licenses';

// The app has no Node types; test/support/sqlite.ts does the same.
const { readFileSync } = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:fs') as { readFileSync(path: string, encoding: 'utf8'): string };

// Jest runs in apps/mobile.
const gradle = readFileSync('modules/youtube-audio/android/build.gradle', 'utf8');
const quickjs = readFileSync('modules/youtube-audio/build-quickjs.sh', 'utf8');
const plugin = readFileSync('plugins/with-chaquopy.js', 'utf8');

const versionOf = (name: string) => LICENSES.find(license => license.name === name)?.version;

it('lists every Python package the build installs, in the same version', () => {
  const ytDlp = /ytDlpVersion = '([^']+)'/.exec(gradle)![1];
  const pins = [...gradle.matchAll(/install ['"]([\w-]+)==([^'"]+)['"]/g)];
  expect(pins).toHaveLength(7);
  for (const [, name, version] of pins) {
    expect([name, versionOf(name)]).toEqual([name, version.replace('$ytDlpVersion', ytDlp)]);
  }
});

it('lists QuickJS and Chaquopy in the versions the build uses', () => {
  expect(quickjs).toContain(versionOf('QuickJS-NG')!);
  expect(plugin).toContain(`com.chaquo.python:gradle:${versionOf('Chaquopy')}`);
});

it('has a notice for each, and nothing under the GPL', () => {
  for (const { name, text, license } of LICENSES) {
    expect([name, text.length > 90]).toEqual([name, true]);
    expect(license).not.toMatch(/GPL/);
  }
  expect(new Set(LICENSES.map(license => license.id)).size).toBe(LICENSES.length);
});
