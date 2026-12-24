/** Reads the data of Server-Sent Events. Comments, names and IDs are skipped. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      // The three line endings of the standard; a final "\r" may be half of a "\r\n"
      const text = buffer.replaceAll(/\r\n|\r(?!$)/g, '\n');
      const blocks = text.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''));
        if (data.length > 0) yield JSON.parse(data.join('\n'));
      }
      if (done) return;
    }
  } finally {
    // Leaving the loop early must close the connection
    await reader.cancel().catch(() => undefined);
  }
}
