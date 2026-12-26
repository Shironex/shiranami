import type { YouTubeSave } from '@/modules/youtube-audio';

export const VIDEO = {
  id: 'abcdefghijk',
  title: 'Snowfall',
  uploader: 'Night Band',
  duration: 214,
  thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
};

/** An entry of the native save queue. */
export function makeSave(changes: Partial<YouTubeSave> = {}): YouTubeSave {
  const { id, title, uploader, duration } = VIDEO;
  return {
    ...{ id, title, uploader, duration, state: 'queued', error: null },
    ...{ written: 0, total: 0, file: null, cover: null },
    ...changes,
  };
}

/** The same entry once its files are on the phone. */
export function finishedSave(changes: Partial<YouTubeSave> = {}): YouTubeSave {
  return makeSave({
    state: 'saved',
    written: 1000,
    total: 1000,
    file: '/data/user/0/app/files/tracks/yt-abcdefghijk.m4a',
    cover: '/data/user/0/app/files/art/yt-abcdefghijk.jpg',
    ...changes,
  });
}
