import type { YouTubeFailure, YouTubeSave } from '@/modules/youtube-audio';

/** What the app says when YouTube does not work. Plain English, no protocol words. */

/** Why a search could not run, as one line above the results. */
export function searchErrorLine(failure: YouTubeFailure): string {
  switch (failure) {
    case 'offline':
      return "You're offline. Search needs an internet connection.";
    case 'network':
      return "Can't reach YouTube. Check your connection, then try again.";
    case 'bot_check':
      return 'YouTube thinks this connection is a robot. Try again later, or on another network.';
    case 'rate_limited':
      return 'Too many searches in a row. Wait a minute, then try again.';
    default:
      return "YouTube search didn't work. Try again, or check for a YouTube update in Settings.";
  }
}

/** Why a song could not be played or saved. One short line under its row. */
export function trackErrorLine(failure: YouTubeFailure): string {
  switch (failure) {
    case 'age_restricted':
      return 'Age restricted, needs a YouTube sign-in';
    case 'region':
      return 'Not available in your country';
    case 'live':
      return "Live or not out yet, can't be played";
    case 'private':
      return 'This video is private';
    case 'members':
      return 'Only for members of this channel';
    case 'unavailable':
      return 'This video is no longer available';
    case 'bot_check':
      return 'YouTube refused this network, try later';
    case 'rate_limited':
      return 'Too many at once, try again in a minute';
    case 'offline':
      return "You're offline";
    case 'network':
      return "Can't reach YouTube";
    case 'no_space':
      return 'Not enough space on this phone';
    default:
      return "Couldn't get this song, try again";
  }
}

/** Where a song in the save queue is, for its row. */
export function savingLine({ state, written, total }: YouTubeSave): string {
  switch (state) {
    case 'queued':
      return 'Waiting to save';
    case 'offline':
      return 'Waiting for a connection';
    case 'saving':
      return `Saving ${total > 0 ? Math.floor(Math.min(written / total, 1) * 100) : 0}%`;
    default:
      return 'Getting ready';
  }
}

/** Why yt-dlp could not be updated, for its Settings row. */
export function updateErrorLine(failure: YouTubeFailure): string {
  switch (failure) {
    case 'signature':
    case 'checksum':
      return "The update couldn't be verified, so it wasn't installed";
    case 'offline':
      return "You're offline. Try again later.";
    default:
      return 'Could not update. Try again later.';
  }
}
