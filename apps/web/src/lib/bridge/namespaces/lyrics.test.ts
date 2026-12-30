import { describe, expect, it, vi } from 'vitest';

const lyricsFetch = vi.fn(async () => ({ synced: null, plain: null, source: null }));

vi.mock('@shiranami/contracts/bindings', () => ({
  commands: {
    lyricsFetch: (...args: unknown[]) => lyricsFetch(...(args as [])),
    serveInfo: async () => ({}),
  },
  events: {},
}));

describe('lyricsApi.fetch', () => {
  it('passes the library row through to the command', async () => {
    // The setup file may already hold the real command surface.
    vi.resetModules();
    const { lyricsApi } = await import('./lyrics');

    await lyricsApi.fetch('Song', 'Artist', undefined, undefined, undefined, 'track-1');

    expect(lyricsFetch).toHaveBeenCalledWith('Song', 'Artist', null, null, null, 'track-1');
  });
});
