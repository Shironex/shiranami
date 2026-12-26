import { requireOptionalNativeModule } from 'expo';

type EventSubscription = { remove: () => void };

/** Why something could not be done, from yt-dlp's message or the phone. */
const FAILURES = [
  /** YouTube wants a sign-in to show this is no robot. */
  'bot_check',
  'rate_limited',
  'age_restricted',
  'region',
  'private',
  'members',
  /** Removed, or never there. */
  'unavailable',
  /** Live now, or not out yet. */
  'live',
  'offline',
  /** There is a connection, but YouTube cannot be reached through it. */
  'network',
  'no_space',
  /** A write failed for another reason than space. */
  'storage',
  /** A yt-dlp update that is not provably yt-dlp's own. */
  'signature',
  'checksum',
  'failed',
] as const;

export type YouTubeFailure = (typeof FAILURES)[number];

export interface YouTubeVideo {
  id: string;
  title: string;
  /** The channel. */
  uploader: string;
  /** Seconds. */
  duration: number;
  thumbnail: string;
}

/** A song on its way to the phone, or there and waiting to be added to the library. */
export interface YouTubeSave extends Omit<YouTubeVideo, 'thumbnail'> {
  state: 'queued' | 'offline' | 'preparing' | 'saving' | 'saved' | 'failed';
  error: YouTubeFailure | null;
  /** Bytes. */
  written: number;
  /** Bytes, 0 until YouTube says. */
  total: number;
  /** Paths of the finished song and its cover. */
  file: string | null;
  cover: string | null;
}

interface NativeYouTubeAudio {
  /** False on phones that are not 64-bit ARM. */
  supported: boolean;
  search(query: string): Promise<string>;
  openStream(videoId: string): Promise<string>;
  ytDlpVersion(): Promise<string>;
  updateYtDlp(): Promise<string>;
  saves(): Promise<YouTubeSave[]>;
  save(video: Omit<YouTubeVideo, 'thumbnail'>): Promise<void>;
  cancelSave(videoId: string): Promise<void>;
  forgetSave(videoId: string): Promise<void>;
  addListener(event: 'onSavesChanged', listener: () => void): EventSubscription;
}

/** Null where the native module is not built in (web, iOS, Jest). */
const native = requireOptionalNativeModule<NativeYouTubeAudio>('YouTubeAudio');

/** Whether this phone can search, play and save YouTube by itself. */
export const youtubeSupported = native?.supported ?? false;

/** The reason in an error from this module; anything unknown is `failed`. */
export function youtubeFailure(error: unknown): YouTubeFailure {
  const code = (error as { code?: unknown } | null)?.code;
  return FAILURES.find(known => known === code) ?? 'failed';
}

function module(): NativeYouTubeAudio {
  if (!native?.supported) throw new Error('YouTube is not supported on this phone');
  return native;
}

export async function searchVideos(query: string): Promise<YouTubeVideo[]> {
  const answer = JSON.parse(await module().search(query)) as { results: YouTubeVideo[] };
  return answer.results;
}

/**
 * Makes sure a video plays and returns a url for the player. The url is on the
 * phone itself and works until the app ends, also when YouTube's own link expires.
 */
export async function openStream(videoId: string): Promise<string> {
  return module().openStream(videoId);
}

/** The version in use. Reading it does not start Python. */
export async function ytDlpVersion(): Promise<string> {
  return module().ytDlpVersion();
}

/** Installs a newer yt-dlp if there is one. Returns the version in use after that. */
export async function updateYtDlp(): Promise<string> {
  return module().updateYtDlp();
}

/** Everything in the save queue, oldest first. It is kept natively and outlives the app's process. */
export async function listSaves(): Promise<YouTubeSave[]> {
  return native?.supported ? native.saves() : [];
}

/** Puts a song in line, or a failed one back in it. Saving goes on without the app's screen. */
export async function startSave({ id, title, uploader, duration }: YouTubeVideo): Promise<void> {
  await module().save({ id, title, uploader, duration });
}

/** Takes a song out of the line and removes what was downloaded of it. */
export async function cancelSave(videoId: string): Promise<void> {
  await module().cancelSave(videoId);
}

/** Drops a finished or failed entry. The files of a finished one stay. */
export async function forgetSave(videoId: string): Promise<void> {
  await module().forgetSave(videoId);
}

/** Calls `listener` whenever something in the queue changed. */
export function addSavesListener(listener: () => void): () => void {
  if (!native?.supported) return () => undefined;
  const subscription = native.addListener('onSavesChanged', listener);
  return () => subscription.remove();
}
