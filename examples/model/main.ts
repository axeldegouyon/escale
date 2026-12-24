import { ScriptedModel, type ChatCall, type Reply } from './scripted-model.ts';

/**
 * Stands in for a language model in the demo store, so that the demo and the end-to-end tests run
 * without a key. It follows a script and understands nothing: connect a real model to see Escale
 * at work.
 */
const HELP = `I am a scripted model. Try:
- Where is my order S-1001?
- Send order S-1001 to 5 place Bellecour, Lyon
- Refund order S-1003
- Can I return a product?
- Show me the returns on this page
- I want to talk to a person`;

interface Order {
  id: number;
  number: string;
  status: string;
}

/** Follows the script of the demo. */
export function demoReply(call: ChatCall): Reply {
  const asked = lastQuestion(call);
  const results = call.messages.slice(asked.index + 1).filter((item) => item.role === 'tool');
  const step = results.length;
  const has = (name: string): boolean => call.tools.includes(name);
  const number = /S-\d{4}/i.exec(asked.text)?.[0].toUpperCase();
  const address = /\bto (?:the )?(\d+[^,]*)(?:, *(.+))?$/i.exec(asked.text.trim());

  if (/person|human|humain/i.test(asked.text) && has('request_handover')) {
    if (step === 0) return use('request_handover', { reason: 'The customer asked for a person' });
    return { text: 'I have passed your request to the team. They will answer you here.' };
  }
  if (/show me/i.test(asked.text) && has('show_section')) {
    if (step === 0) return use('show_section', { section: 'returns' });
    return {
      text: /"shown":true/.test(call.last)
        ? 'Here it is, on the page.'
        : 'I cannot show it from here. A product can come back within 30 days.',
    };
  }
  if (number && has('find_orders')) {
    if (step === 0) return use('find_orders', { number });
    const order = orderOf(results);
    if (!order) return { text: `I cannot find the order ${number}.` };
    const change = address
      ? use('update_order', {
          id: order.id,
          shipping_address: address[1]!.trim(),
          ...(address[2] ? { shipping_city: address[2].trim() } : {}),
        })
      : /refund|money back/i.test(asked.text)
        ? use('refund_order', { order_number: order.number })
        : null;
    if (!change) return { text: `Your order **${order.number}** is **${order.status}**.` };
    if (step === 1) return use('get_order', { id: order.id });
    if (step === 2) return change;
    return {
      text: /^(refused|error)|cannot|more than/i.test(call.last) ? call.last : 'It is done.',
    };
  }
  if (/return|refund|deliver|retour|livr/i.test(asked.text) && has('search_knowledge')) {
    if (step === 0) return use('search_knowledge', { query: asked.text });
    return { text: 'You can send a product back within 30 days after its delivery.' };
  }
  return { text: HELP };
}

const use = (name: string, args: Record<string, unknown>): Reply => ({ calls: [{ name, args }] });

/** Finds the last thing the person wrote, before the tools ran. */
function lastQuestion(call: ChatCall): { text: string; index: number } {
  const index = call.messages.findLastIndex((message) => message.role === 'user');
  const content = call.messages[index]?.content;
  return { index, text: typeof content === 'string' ? content : JSON.stringify(content ?? '') };
}

/** Reads the first order that a tool gave. */
function orderOf(results: ChatCall['messages']): Order | null {
  const text = JSON.stringify(results.map((item) => item.content)).replaceAll('\\', '');
  const id = /"id":(\d+)/.exec(text)?.[1];
  const number = /"number":"(S-\d{4})"/.exec(text)?.[1];
  const status = /"status":"(preparing|sent|delivered|cancelled)"/.exec(text)?.[1];
  return id && number && status ? { id: Number(id), number, status } : null;
}

/** Chooses the procedure of a request, by its words. */
function classify(input: string): object {
  const { message } = JSON.parse(input) as { message: string };
  const procedure = /refund|money back/i.test(message)
    ? 'Refund an order'
    : /\bto \d+/i.test(message)
      ? 'Change the delivery address'
      : 'none';
  return { procedure, topic: 'none', category: 'none', negative: false, injection: false };
}

/** Starts the scripted model of the demo. */
export async function startModel(port = 0, host = '127.0.0.1'): Promise<ScriptedModel> {
  const model = new ScriptedModel();
  model.respond(demoReply);
  model.structure((name, input) => (name === 'classification' ? classify(input) : undefined));
  return model.start(port, host);
}

if (import.meta.main) {
  const model = await startModel(Number(process.env['PORT'] ?? 8099), '0.0.0.0');
  console.log('The scripted model is ready');
  process.once('SIGTERM', () => void model.stop().then(() => process.exit(0)));
}
