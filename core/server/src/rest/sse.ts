const KEEP_ALIVE_MS = 15_000;

interface StreamHooks {
  /** Gives the last event to send when the source fails after the start. */
  onError(error: unknown): object;
  /** Called when the reader leaves. */
  onLeave(): void;
}

/**
 * Streams values as Server-Sent Events. A comment is sent while nothing happens, so that no proxy
 * closes the connection.
 */
export function eventStream(
  events: AsyncIterator<object>,
  first: IteratorResult<object> | null,
  hooks: StreamHooks,
): Response {
  const encoder = new TextEncoder();
  let timer: NodeJS.Timeout | undefined;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (text: string): void => {
        if (open) controller.enqueue(encoder.encode(text));
      };
      const send = (event: object): void => {
        const name = 'type' in event ? String(event.type) : 'update';
        write(`event: ${name}\ndata: ${JSON.stringify(event)}\n\n`);
      };
      timer = setInterval(() => write(': keep-alive\n\n'), KEEP_ALIVE_MS);
      write(': open\n\n');
      try {
        let next = first ?? (await events.next());
        while (open && !next.done) {
          send(next.value);
          next = await events.next();
        }
      } catch (error) {
        send(hooks.onError(error));
      } finally {
        clearInterval(timer);
        if (open) controller.close();
        open = false;
      }
    },
    async cancel() {
      open = false;
      clearInterval(timer);
      // First, because a source that waits for its next event cannot return before it
      hooks.onLeave();
      await events.return?.(undefined);
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' },
  });
}
