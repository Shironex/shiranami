import { isDroppedDefault, isPublicCleartext, serverAddress } from '@/lib/server-address';

const globals = globalThis as unknown as { __DEV__: boolean };
const devFlag = globals.__DEV__;

afterEach(() => {
  globals.__DEV__ = devFlag;
});

describe('serverAddress', () => {
  it('treats the saved localhost default as unset in a release build only', () => {
    globals.__DEV__ = false;
    for (const value of ['http://localhost:3000', ' HTTP://localhost:3000/ '.toLowerCase()]) {
      expect(serverAddress(value)).toBe('');
      expect(isDroppedDefault(value)).toBe(true);
    }
    expect(serverAddress('http://localhost:4000')).toBe('http://localhost:4000');

    globals.__DEV__ = true;
    expect(serverAddress('http://localhost:3000')).toBe('http://localhost:3000');
  });

  it('is empty without an http(s) address', () => {
    expect(serverAddress('')).toBe('');
    expect(serverAddress('192.168.1.5:3000')).toBe('');
  });
});

describe('isPublicCleartext', () => {
  it.each([
    'http://music.example.com',
    'http://8.8.8.8:3000',
    'http://172.32.0.1',
    'http://100.128.0.1',
    'http://134744072',
    'http://192.168.1.2@example.com',
    'http://fc00.example.com',
    'http://[2001:db8::1]:3000',
  ])('warns about %s', url => {
    expect(isPublicCleartext(url)).toBe(true);
  });

  it.each([
    'https://music.example.com',
    'http://localhost:3000',
    'http://127.0.0.1',
    'http://10.0.2.2:3000',
    'http://172.16.0.1',
    'http://192.168.1.20:3000/base',
    'http://169.254.1.1',
    'http://100.64.0.1',
    'http://nas:3000',
    'http://Studio.local.:3000',
    'http://[::1]:3000',
    'http://[fd12:3456::1]',
    'http://[fe80::1]',
  ])('does not warn about %s', url => {
    expect(isPublicCleartext(url)).toBe(false);
  });
});
