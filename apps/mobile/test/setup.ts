/**
 * Node 22.4 onwards puts Web Storage on the Node global itself: `sessionStorage`
 * is a working store, and `localStorage` is `undefined` unless the process was
 * started with `--localstorage-file`. Both names therefore already exist when
 * jsdom installs its own, and Vitest leaves the ones it finds alone - so a test
 * reaching for bare `localStorage` gets nothing at all, while the code under
 * test reads and writes `window.localStorage`. Under Vitest `window` is the
 * global, so defining the two names here gives both sides one store again, on
 * any Node version and whichever pool the tests run in.
 */
import { beforeEach } from 'vitest';

class MemoryStorage implements Storage {
  #items = new Map<string, string>();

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

const stores = {
  localStorage: new MemoryStorage(),
  sessionStorage: new MemoryStorage(),
} as const;

for (const [name, store] of Object.entries(stores)) {
  Object.defineProperty(globalThis, name, { configurable: true, value: store });
}

// One test's session must never be visible to the next.
beforeEach(() => {
  for (const store of Object.values(stores)) store.clear();
});
