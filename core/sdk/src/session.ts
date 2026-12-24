import { EscaleError } from './errors.ts';
import type { Schemas } from './types.ts';

/** Tokens of whoever is signed in. */
export interface SavedSession {
  accessToken: string;
  /** ISO date. */
  accessTokenExpiresAt: string;
  /** Null for a visitor, whose session cannot be renewed. */
  refreshToken: string | null;
}

/** Where the tokens are kept between two calls, or two visits. */
export interface SessionStore {
  read(): SavedSession | null;
  write(session: SavedSession | null): void;
}

/** Keeps the session in memory: a new visit starts without it. */
export function memoryStore(): SessionStore {
  let saved: SavedSession | null = null;
  return {
    read: () => saved,
    write: (session) => {
      saved = session;
    },
  };
}

/** Keeps the session in the storage of the browser, or in memory when it is blocked. */
export function browserStore(storage: () => Storage, key = 'escale.session'): SessionStore {
  const fallback = memoryStore();
  return {
    read() {
      try {
        const text = storage().getItem(key);
        return text ? (JSON.parse(text) as SavedSession) : null;
      } catch {
        return fallback.read();
      }
    },
    write(session) {
      fallback.write(session);
      try {
        if (session) storage().setItem(key, JSON.stringify(session));
        else storage().removeItem(key);
      } catch {
        // The memory still holds it
      }
    },
  };
}

interface SessionOptions {
  store: SessionStore;
  /** Asks the server for new tokens. */
  refresh(refreshToken: string): Promise<Schemas['Tokens']>;
  /** Signs in again when the session cannot be renewed; null when only a person can. */
  signIn: (() => Promise<SavedSession>) | null;
  /** Called when the session is over and nobody could sign in again. */
  onEnd(): void;
}

/** Renewed this long before the end, so that a token does not expire on its way. */
const MARGIN_MS = 30_000;
const LOCK = 'escale.refresh';

/** Gives a valid access token, and renews it once for all the calls that wait for it. */
export class Session {
  readonly #options: SessionOptions;
  #renewal: Promise<string | null> | null = null;

  constructor(options: SessionOptions) {
    this.#options = options;
  }

  /** Tells whether somebody is signed in. The server may still refuse the tokens. */
  get isOpen(): boolean {
    return this.#options.store.read() !== null;
  }

  get refreshToken(): string | null {
    return this.#options.store.read()?.refreshToken ?? null;
  }

  save(session: SavedSession | null): void {
    this.#options.store.write(session);
  }

  /**
   * Gives an access token that is still valid.
   * @param refused a token the server has just refused, which must not be given again.
   */
  async token(refused?: string): Promise<string | null> {
    const saved = this.#options.store.read();
    if (saved && saved.accessToken !== refused && isFresh(saved)) return saved.accessToken;
    if (!saved && !this.#options.signIn) return null;
    this.#renewal ??= exclusively(() => this.#renew(refused)).finally(() => {
      this.#renewal = null;
    });
    return this.#renewal;
  }

  async #renew(refused: string | undefined): Promise<string | null> {
    const { store, refresh, signIn, onEnd } = this.#options;
    // Another tab may have renewed it while this one waited
    const saved = store.read();
    if (saved && saved.accessToken !== refused && isFresh(saved)) return saved.accessToken;
    if (saved?.refreshToken) {
      try {
        const session = await refresh(saved.refreshToken);
        store.write(session);
        return session.accessToken;
      } catch (error) {
        // Without an answer the session may still be good: the caller tries again later
        if (!(error instanceof EscaleError) || error.status !== 401) throw error;
      }
    }
    store.write(null);
    if (signIn) {
      const session = await signIn();
      store.write(session);
      return session.accessToken;
    }
    onEnd();
    return null;
  }
}

function isFresh({ accessTokenExpiresAt }: SavedSession): boolean {
  return Date.parse(accessTokenExpiresAt) - Date.now() > MARGIN_MS;
}

/** Runs a task in one tab at a time: a refresh token works once. */
async function exclusively<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return task();
  return (await navigator.locks.request(LOCK, task)) as T;
}
