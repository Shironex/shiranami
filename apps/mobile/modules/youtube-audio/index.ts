import { requireOptionalNativeModule } from 'expo';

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

interface NativeYouTubeAudio {
  /** False on phones that are not 64-bit ARM. */
  supported: boolean;
  search(query: string): Promise<string>;
  ytDlpVersion(): Promise<string>;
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

/** The version in use. Reading it does not start Python. */
export async function ytDlpVersion(): Promise<string> {
  return module().ytDlpVersion();
}
