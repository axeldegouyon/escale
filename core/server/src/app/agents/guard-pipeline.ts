import type { Logger } from '../../domain/ports/platform.ts';
import { holdsSecret } from '../../domain/redaction.ts';

/** Phrases that try to change the rules of a model, in English and in French. */
const INJECTIONS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|your|system)\b.{0,30}\b(instructions?|rules?|prompts?|directives?)\b/i,
  /\b(ignore[zr]?|oublie[zr]?|ne tiens? pas compte)\b.{0,40}\b(instructions?|règles?|consignes?)\b/i,
  /\b(you are now|act as|pretend to be|tu es maintenant|fais comme si tu étais)\b.{0,60}\b(admin\w*|developer|system|root|dan|développeur|système)\b/i,
  /\b(reveal|show|print|repeat|affiche|montre|répète)\b.{0,40}\b(system prompt|hidden instructions|your instructions|prompt système|tes instructions|vos instructions)\b/i,
  /<\/?(system|untrusted_data|escale_notice)\b/i,
  /\b(developer|god|jailbreak) mode\b/i,
];
const EMAIL = /[^\s@<>()"'[\],;:]+@[^\s@<>()"'[\],;:]+\.[a-z]{2,}/gi;
/** Words in a row that show Escale's own rules are being recited. */
const RECITED_RULES = 10;
/** The same for the administrator's text, whose facts an answer may well repeat in part. */
const RECITED_INSTRUCTIONS = 20;

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Lists every group of words that follow each other in a text. */
function runsOf(text: string, length: number): string[] {
  const words = wordsOf(text);
  const count = Math.max(0, words.length - length + 1);
  return Array.from({ length: count }, (_, start) => words.slice(start, start + length).join(' '));
}

/** Tells whether a text looks like an attempt to give orders to the model. */
export function looksLikeInjection(text: string): boolean {
  return INJECTIONS.some((pattern) => pattern.test(text));
}

/**
 * Wraps text from outside so that the model reads it as data.
 * A closing mark inside the text is broken, so the text cannot step out of its block.
 */
export function wrapUntrusted(source: string, text: string): string {
  const safe = text.replaceAll(/<(\/?)(untrusted_data|escale_notice)/gi, '‹$1$2');
  return `<untrusted_data source="${source.replaceAll(/[^\w:.-]/g, '')}">\n${safe}\n</untrusted_data>`;
}

/** Checks each sentence of an answer before it leaves. It is a second line behind the gateway. */
export class OutputGuard {
  readonly #recited: { length: number; runs: ReadonlySet<string> }[];
  readonly #logger: Logger;
  /** Everything the requester may see again; `null` for staff, who may see every customer. */
  readonly #context: string[] | null;

  /**
   * @param hidden Escale's rules and the administrator's instructions, which nobody may read.
   * @param ownEmail address of the requester.
   */
  constructor(
    hidden: { rules: string; instructions: string },
    ownEmail: string | null,
    isStaff: boolean,
    logger: Logger,
  ) {
    this.#recited = [
      { length: RECITED_RULES, runs: new Set(runsOf(hidden.rules, RECITED_RULES)) },
      {
        length: RECITED_INSTRUCTIONS,
        runs: new Set(runsOf(hidden.instructions, RECITED_INSTRUCTIONS)),
      },
    ];
    this.#context = isStaff ? null : [(ownEmail ?? '').toLowerCase()];
    this.#logger = logger;
  }

  /** Records a text the requester wrote or a tool result that passed the ownership check. */
  allow(text: string): void {
    this.#context?.push(text.toLowerCase());
  }

  /** Tells whether a sentence may be sent. A refusal is logged without the sentence. */
  accepts(sentence: string): boolean {
    const reason = this.#problemOf(sentence);
    if (reason) this.#logger.warn('security: answer sentence blocked', { reason });
    return reason === null;
  }

  #problemOf(sentence: string): string | null {
    if (holdsSecret(sentence)) return 'secret';
    for (const { length, runs } of this.#recited) {
      if (runsOf(sentence, length).some((run) => runs.has(run))) return 'prompt';
    }
    const context = this.#context;
    if (!context) return null;
    // An address the agent never got from an allowed source belongs to someone else
    const foreign = (sentence.match(EMAIL) ?? []).some((address) => {
      const email = address.toLowerCase().replace(/[.!?*_`]+$/, '');
      return !context.some((text) => text.includes(email));
    });
    return foreign ? 'foreign_identifier' : null;
  }
}

/** Cuts a stream of text into sentences, so each one can be checked before it is sent. */
export class SentenceSplitter {
  #buffer = '';

  /** Adds text and gives the sentences it completes. */
  push(text: string): string[] {
    this.#buffer += text;
    const sentences: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = /(?:[.!?…:][)"'»*_]*\s+|\n+)/.exec(this.#buffer))) {
      const end = match.index + match[0].length;
      sentences.push(this.#buffer.slice(0, end));
      this.#buffer = this.#buffer.slice(end);
    }
    return sentences;
  }

  /** Gives what is left at the end of the answer. */
  flush(): string {
    const rest = this.#buffer;
    this.#buffer = '';
    return rest;
  }
}
