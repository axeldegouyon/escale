import type { components, operations } from './generated/contract.ts';
import type { OPERATIONS } from './generated/operations.ts';

/** Every object of the API, by name. */
export type Schemas = components['schemas'];
/** Name of an operation of the API. */
export type OperationId = keyof operations & keyof typeof OPERATIONS;

type Content<T> = T extends { content: infer C } ? C : never;
type JsonOf<T> = T extends { 'application/json': infer J } ? J : never;
type Part<Op, Name extends string> = Op extends { parameters: infer P }
  ? Name extends keyof P
    ? P[Name]
    : undefined
  : undefined;
type BodyOf<Op> = Op extends { requestBody: infer B } ? JsonOf<Content<B>> : undefined;
type Success<Op> = Op extends { responses: infer R }
  ? R[Extract<keyof R, 200 | 201 | 202 | 204>]
  : never;

/** Operations that send a file. */
type UploadId = {
  [Id in OperationId]: (typeof OPERATIONS)[Id] extends { upload: true } ? Id : never;
}[OperationId];

type Given<Name extends string, T> = [Exclude<T, undefined>] extends [never]
  ? unknown
  : undefined extends T
    ? { [K in Name]?: T }
    : { [K in Name]: T };

/** What an operation needs. A part it does not have cannot be given. */
export type RequestOf<Id extends OperationId> = Given<'path', Part<operations[Id], 'path'>> &
  Given<'query', Part<operations[Id], 'query'>> &
  (Id extends UploadId
    ? { file: Blob; fileName?: string }
    : Given<'body', BodyOf<operations[Id]>>) & {
    /** Stops the request. */
    signal?: AbortSignal;
  };

/** What an operation answers. */
export type ReplyOf<Id extends OperationId> = (typeof OPERATIONS)[Id]['reply'] extends 'json'
  ? JsonOf<Content<Success<operations[Id]>>>
  : (typeof OPERATIONS)[Id]['reply'] extends 'file'
    ? Blob
    : undefined;

type EventOf<Id extends OperationId> =
  Success<operations[Id]> extends {
    content: { 'text/event-stream': infer E };
  }
    ? E
    : never;

/** Operations that answer with a stream of events. */
export type StreamId = {
  [Id in OperationId]: [EventOf<Id>] extends [never] ? never : Id;
}[OperationId];
/** Operations that answer once. */
export type CallId = Exclude<OperationId, StreamId>;
/** Event of a streaming operation. */
export type StreamEvent<Id extends StreamId> = EventOf<Id>;

/** Event of a conversation. */
export type AgentEvent = Schemas['AgentEvent'];
/** One kind of event of a conversation. */
export type AgentEventOf<Type extends AgentEvent['type']> = Extract<AgentEvent, { type: Type }>;
/** What an action would do, as Escale wrote it from its real arguments. */
export type ActionCard = Schemas['ActionCard'];
/** What a client knows of its conversation. */
export type Conversation = Schemas['Conversation'];
/** Why a request failed (RFC 9457). */
export type Problem = Schemas['Problem'];

/** Arguments of a call: they may be left out when nothing is needed. */
export type Arguments<Id extends OperationId> =
  Record<never, never> extends RequestOf<Id> ? [request?: RequestOf<Id>] : [request: RequestOf<Id>];
