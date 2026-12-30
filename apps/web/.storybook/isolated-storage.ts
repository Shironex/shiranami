/**
 * Gives each story test file its own web storage.
 *
 * Browser mode runs the files side by side in iframes of one origin, so they
 * share the real localStorage. A persisted store reads it when its module
 * loads: a file that starts while another one has, say, a slowed speed or low
 * performance mode saved would open with those settings and fail at random.
 *
 * Must be imported before anything that pulls in a store.
 */
class MemoryStorage implements Storage {
  readonly #items = new Map<string, string>();

  get length(): number {
    return this.#items.size;
  }

  key(index: number): string | null {
    return [...this.#items.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.#items.get(String(key)) ?? null;
  }

  setItem(key: string, value: string): void {
    this.#items.set(String(key), String(value));
  }

  removeItem(key: string): void {
    this.#items.delete(String(key));
  }

  clear(): void {
    this.#items.clear();
  }
}

for (const name of ['localStorage', 'sessionStorage'] as const) {
  Object.defineProperty(window, name, { value: new MemoryStorage(), configurable: true });
}
