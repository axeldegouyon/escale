import { Chat, type ChatOptions } from './chat.ts';
import { errorOf, EscaleError } from './errors.ts';
import { readEvents } from './event-stream.ts';
import { OPERATIONS } from './generated/operations.ts';
import { memoryStore, Session, type SavedSession, type SessionStore } from './session.ts';
import type {
  Arguments,
  CallId,
  OperationId,
  ReplyOf,
  Schemas,
  StreamEvent,
  StreamId,
} from './types.ts';

export interface EscaleClientOptions {
  /** Address of the Escale Core, such as `https://support.example.com`. */
  baseUrl: string;
  /** Where the session is kept; in memory by default. */
  store?: SessionStore;
  /**
   * Gives a token of the host app for the signed-in customer. It is called to open the session,
   * and again when the session is over.
   */
  hostToken?: () => Promise<string>;
  /** Called when the session is over and a person has to sign in again. */
  onSignedOut?: () => void;
  /** Replaces the `fetch` of the platform. */
  fetch?: typeof fetch;
}

interface AnyRequest {
  path?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  file?: Blob;
  fileName?: string;
  signal?: AbortSignal;
}
type SignIn = Schemas['SignIn'];

const FIRST_WAIT_MS = 1_000;
const MAX_WAIT_MS = 30_000;

/** Calls every operation of an Escale server, and keeps the session of one person. */
export class EscaleClient {
  /** Address of the server, without a slash at its end. */
  readonly baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #session: Session;

  constructor(options: EscaleClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    // Called without a receiver, as browsers ask for
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    const { hostToken } = options;
    this.#session = new Session({
      store: options.store ?? memoryStore(),
      refresh: (refreshToken) => this.call('refreshSession', { body: { refreshToken } }),
      signIn: hostToken ? async () => this.#openCustomer(await hostToken()) : null,
      onEnd: () => options.onSignedOut?.(),
    });
  }

  /** Tells whether a session is kept. The server may still refuse it. */
  get isSignedIn(): boolean {
    return this.#session.isOpen;
  }

  /**
   * Calls an operation of the API.
   * @throws EscaleError when the server refuses or does not answer.
   */
  async call<Id extends CallId>(id: Id, ...[request]: Arguments<Id>): Promise<ReplyOf<Id>> {
    const response = await this.#send(id, (request ?? {}) as AnyRequest);
    const { reply } = OPERATIONS[id];
    if (reply === 'json') return (await response.json()) as ReplyOf<Id>;
    if (reply === 'file') return (await response.blob()) as ReplyOf<Id>;
    await response.body?.cancel();
    return undefined as ReplyOf<Id>;
  }

  /**
   * Calls an operation that answers with events, and gives them as they come.
   * @throws EscaleError when the server refuses, or when the connection breaks.
   */
  async *stream<Id extends StreamId>(
    id: Id,
    ...[request]: Arguments<Id>
  ): AsyncGenerator<StreamEvent<Id>> {
    const response = await this.#send(id, (request ?? {}) as AnyRequest);
    if (!response.body) return;
    try {
      yield* readEvents(response.body) as AsyncGenerator<StreamEvent<Id>>;
    } catch (error) {
      throw networkError(error);
    }
  }

  /**
   * Follows the changes of a ticket, or of the inbox, until the signal stops it.
   * It connects again on its own, and calls `onChange` then too: something may have been missed.
   */
  async follow(
    target: { ticketId: string } | 'inbox',
    onChange: (update: Schemas['LiveUpdate'] | null) => void,
    signal: AbortSignal,
  ): Promise<void> {
    let wait = FIRST_WAIT_MS;
    let connected = false;
    while (!signal.aborted) {
      try {
        const updates =
          target === 'inbox'
            ? this.stream('followInbox', { signal })
            : this.stream('followTicket', { path: { id: target.ticketId }, signal });
        if (connected) onChange(null);
        connected = true;
        for await (const update of updates) {
          wait = FIRST_WAIT_MS;
          onChange(update);
        }
      } catch (error) {
        if (signal.aborted) return;
        const isFinal = error instanceof EscaleError && [401, 403, 404].includes(error.status);
        if (isFinal) throw error;
        wait = Math.min(wait * 2, MAX_WAIT_MS);
      }
      await pause(wait, signal);
    }
  }

  /** Signs a staff member in. An error with the reason `totp_required` asks for a second factor. */
  async signInStaff(credentials: SignIn): Promise<Schemas['StaffSession']> {
    const session = await this.call('signInStaff', { body: credentials });
    this.#session.save(session.tokens);
    return session;
  }

  /** Accepts a setup or invitation link, and signs in. */
  async acceptInvitation(body: Schemas['InvitationAcceptance']): Promise<Schemas['StaffSession']> {
    const session = await this.call('acceptInvitation', { body });
    this.#session.save(session.tokens);
    return session;
  }

  /** Signs a customer in with a token of the host app. */
  async signInCustomer(token: string): Promise<void> {
    this.#session.save(await this.#openCustomer(token));
  }

  /** Opens the session of a visitor, with the answer to the CAPTCHA when the server has one. */
  async startVisitor(options: { language?: string; captchaToken?: string } = {}): Promise<void> {
    const { accessToken, expiresAt } = await this.call('startVisitorSession', { body: options });
    this.#session.save({ accessToken, accessTokenExpiresAt: expiresAt, refreshToken: null });
  }

  /** Proves the identity again, before a destructive action. */
  async stepUp(proof: Schemas['StepUp']): Promise<void> {
    const refreshToken = this.#session.refreshToken;
    const { accessToken, expiresAt } = await this.call('stepUp', { body: proof });
    this.#session.save({ accessToken, accessTokenExpiresAt: expiresAt, refreshToken });
  }

  /** Closes the session, on the server too. */
  async signOut(): Promise<void> {
    const { refreshToken } = this.#session;
    this.#session.save(null);
    if (refreshToken) await this.call('revokeSession', { body: { refreshToken } });
  }

  /** Opens a conversation with the agent. */
  startChat(options: ChatOptions = {}): Promise<Chat> {
    return Chat.start(this, options);
  }

  async #openCustomer(token: string): Promise<SavedSession> {
    return (await this.call('startCustomerSession', { body: { token } })).tokens;
  }

  /** Sends a request, a second time with new tokens when the first ones were refused. */
  async #send(id: OperationId, request: AnyRequest): Promise<Response> {
    const isOpen = isPublic(id);
    const token = isOpen ? null : await this.#session.token();
    const response = await this.#request(id, request, token);
    if (response.ok) return response;
    const error = await errorOf(response);
    if (response.status !== 401 || !token) throw error;
    const renewed = await this.#session.token(token);
    if (!renewed) throw error;
    const second = await this.#request(id, request, renewed);
    if (second.ok) return second;
    throw await errorOf(second);
  }

  async #request(id: OperationId, request: AnyRequest, token: string | null): Promise<Response> {
    const { method, path } = OPERATIONS[id];
    const address = path.replaceAll(/\{(\w+)\}/g, (_mark, name: string) => {
      const value = request.path?.[name];
      if (!value) throw new TypeError(`${id} needs the path parameter "${name}"`);
      return encodeURIComponent(value);
    });
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined && value !== null) query.set(name, String(value));
    }
    const headers: Record<string, string> = {};
    if (token) headers['authorization'] = `Bearer ${token}`;
    let body: BodyInit | undefined;
    if (request.file) {
      body = new FormData();
      body.set('file', request.file, request.fileName ?? 'file');
    } else if (request.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.body);
    }
    const search = query.size > 0 ? `?${query.toString()}` : '';
    try {
      return await this.#fetch(`${this.baseUrl}${address}${search}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        ...(request.signal ? { signal: request.signal } : {}),
        // The session travels in the header only
        credentials: 'omit',
      });
    } catch (error) {
      throw networkError(error);
    }
  }
}

/** Operations that work without a session. */
function isPublic(id: OperationId): boolean {
  return 'public' in OPERATIONS[id];
}

/** Tells a broken connection from an error of the server; a stop asked by the caller stays as it is. */
function networkError(error: unknown): unknown {
  if (error instanceof EscaleError) return error;
  if (error instanceof Error && error.name === 'AbortError') return error;
  return new EscaleError({ title: 'The server cannot be reached' }, undefined, error);
}

/** Waits, or returns at once when the signal stops. */
function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, milliseconds);
    signal.addEventListener('abort', end);
  });
}
