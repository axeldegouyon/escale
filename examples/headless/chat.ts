import { createInterface } from 'node:readline/promises';
import { EscaleClient, EscaleError, type AgentEvent } from '@escale/sdk';

/**
 * A whole front end in a terminal, with `@escale/sdk` alone.
 * Usage: node examples/headless/chat.ts [customer]
 */
const coreUrl = process.env['ESCALE_CORE_URL'] ?? 'http://localhost:8080';
const storeUrl = process.env['STORE_API_URL'] ?? 'http://localhost:8090';
const customer = process.argv[2] ?? 'alice';

/** Asks the host app who the person is, as a page of the store does. */
async function hostToken(): Promise<string> {
  const response = await fetch(`${storeUrl}/escale-token?customer=${encodeURIComponent(customer)}`);
  if (!response.ok) throw new Error(`The store does not know ${customer}`);
  return ((await response.json()) as { token: string }).token;
}

const escale = new EscaleClient({ baseUrl: coreUrl, hostToken });
const chat = await escale.startChat({
  tools: {
    show_section: ({ section }) => {
      console.log(`  [the page would show "${String(section)}"]`);
      return { shown: true };
    },
  },
});
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const lines = terminal[Symbol.asyncIterator]();

/** Asks a question. @returns null at the end of the input. */
async function ask(question: string): Promise<string | null> {
  process.stdout.write(question);
  const { value, done } = await lines.next();
  return done ? null : String(value).trim();
}

/** Prints an answer as it comes, and asks for a decision when the agent proposes an action. */
async function show(events: AsyncIterable<AgentEvent>): Promise<void> {
  const proposed: string[] = [];
  for await (const event of events) {
    switch (event.type) {
      case 'text':
        process.stdout.write(event.text);
        break;
      case 'tool_progress':
        if (event.status === 'started') console.log(`  … ${event.title}`);
        break;
      case 'action':
        console.log(`\n  [${event.action.title}] ${event.action.body} (${event.action.status})`);
        for (const { label, value } of event.action.details) console.log(`    ${label}: ${value}`);
        if (event.action.status === 'proposed') proposed.push(event.action.id);
        break;
      case 'handover':
        console.log(`\n  A person will answer in the ticket ${event.ticketLabel ?? ''}`);
        break;
      case 'error':
        console.log(`\n  ${event.message}`);
        break;
    }
  }
  console.log();
  for (const id of proposed) {
    const answer = await ask('Confirm? (y/n) ');
    await show(answer?.toLowerCase() === 'y' ? chat.confirm(id) : chat.cancel(id));
  }
}

console.log(`You are ${customer}. An AI agent answers you. An empty line ends the chat.`);
for (;;) {
  const text = await ask('> ');
  if (!text) break;
  try {
    await show(chat.send(text));
  } catch (error) {
    if (!(error instanceof EscaleError)) throw error;
    console.error(error.message);
  }
}
terminal.close();
