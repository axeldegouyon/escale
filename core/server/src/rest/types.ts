import type { Principal } from '../domain/principal.ts';
import type { components, operations } from './generated/contract.ts';

export type OperationId = keyof operations;
export type Schemas = components['schemas'];

type Content<T> = T extends { content: infer C } ? C : never;
type JsonOf<T> = T extends { 'application/json': infer J } ? J : never;
type Part<Op, Name extends string> = Op extends { parameters: infer P }
  ? Name extends keyof P
    ? NonNullable<P[Name]>
    : never
  : never;
type Success<Op> = Op extends { responses: infer R }
  ? R[Extract<keyof R, 200 | 201 | 202 | 204>]
  : never;

/** A file sent as the answer of an operation. */
export interface FileReply {
  data: Buffer;
  mediaType: string;
  /** Sets the name of the download; without it the browser may show the file. */
  fileName?: string;
  /** How long a browser may keep it; nothing is kept by default. */
  maxAge?: number;
}

/** What the handler of an operation gives back, as its contract says. */
export type Reply<Id extends OperationId> =
  Content<Success<operations[Id]>> extends infer C
    ? [C] extends [never]
      ? void
      : C extends { 'application/json': infer J }
        ? J
        : C extends { 'text/event-stream': infer E }
          ? AsyncIterable<E>
          : C extends Record<string, unknown>
            ? FileReply
            : void
    : never;

/** A validated request of one operation. */
export interface ApiRequest<Id extends OperationId = OperationId> {
  /** Null for an operation open to the public. */
  principal: Principal | null;
  path: Part<operations[Id], 'path'>;
  query: Part<operations[Id], 'query'>;
  body: JsonOf<Content<NonNullable<operations[Id] extends { requestBody?: infer B } ? B : never>>>;
  file: { name: string; data: Buffer } | null;
  /** Aborted when the client leaves. */
  signal: AbortSignal;
}

export type Handler<Id extends OperationId> = (request: ApiRequest<Id>) => Promise<Reply<Id>>;
/** One handler per operation of the contract: a missing one does not compile. */
export type Handlers = { [Id in OperationId]: Handler<Id> };
/** The handlers of one module. */
export type HandlersOf<Id extends OperationId> = Pick<Handlers, Id>;
