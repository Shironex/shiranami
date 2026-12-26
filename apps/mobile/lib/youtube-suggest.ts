import { timeoutSignal } from '@/lib/sync-client';

const SUGGEST_URL = 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=';
const REQUEST_TIMEOUT_MS = 5_000;

/** What YouTube's own search box would suggest. Sent without cookies or a key. */
export async function suggestSearches(query: string): Promise<string[]> {
  const { signal, done } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(SUGGEST_URL + encodeURIComponent(query), {
      credentials: 'omit',
      signal,
    });
    if (!res.ok) throw new Error(`suggestions answered ${res.status}`);
    // ["query", ["suggestion", ...], ...]
    const body: unknown = await res.json();
    const list: unknown = Array.isArray(body) ? body[1] : null;
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [];
  } finally {
    done();
  }
}
