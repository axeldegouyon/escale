const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  agrave: 'à',
  acirc: 'â',
  ccedil: 'ç',
  ocirc: 'ô',
  ucirc: 'û',
  ugrave: 'ù',
  icirc: 'î',
  euro: '€',
  laquo: '«',
  raquo: '»',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  bull: '•',
};
/** Elements whose content is not text for a reader. */
const SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'svg', 'head', 'iframe']);
const BLOCKS = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'table',
  'tr',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'figure',
  'form',
  'nav',
  'aside',
  'dl',
  'dt',
  'dd',
]);

/** Replaces character references by their characters, once. */
function decodeEntities(text: string): string {
  return text.replaceAll(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? match;
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** Keeps only the link targets a reader can follow safely. */
function safeHref(attributes: string): string | null {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
  const href = decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  return /^(https?:\/\/|mailto:)/i.test(href) && !/[\s()<>]/.test(href) ? href : null;
}

/** Converts a web page to Markdown: headings, lists, links, emphasis and code. The rest is text. */
export function htmlToMarkdown(html: string): string {
  let output = '';
  let skipping: string | null = null;
  let preformatted = false;
  const lists: { ordered: boolean; count: number }[] = [];
  const links: (string | null)[] = [];
  const breakBlock = (): void => {
    output = `${output.trimEnd()}\n\n`;
  };
  const tokens = html
    .replaceAll(/<!--[\s\S]*?(?:-->|$)|<!doctype[^>]*>/gi, '')
    .matchAll(/<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+|<)/gi);
  for (const [, closing, rawName, attributes = '', text] of tokens) {
    const name = rawName?.toLowerCase();
    if (skipping) {
      if (closing && name === skipping) skipping = null;
      continue;
    }
    if (text !== undefined) {
      const decoded = decodeEntities(text);
      const spaced = preformatted ? decoded : decoded.replaceAll(/\s+/g, ' ');
      output += /\s$/.test(output) && !preformatted ? spaced.trimStart() : spaced;
      continue;
    }
    if (!name) continue;
    if (SKIPPED.has(name)) {
      if (!closing && !attributes.endsWith('/')) skipping = name;
    } else if (/^h[1-6]$/.test(name)) {
      breakBlock();
      if (!closing) output += `${'#'.repeat(Number(name[1]))} `;
    } else if (name === 'li') {
      if (closing) continue;
      const list = lists.at(-1) ?? { ordered: false, count: 0 };
      list.count += 1;
      const indent = '  '.repeat(Math.max(0, lists.length - 1));
      output = `${output.trimEnd()}\n${indent}${list.ordered ? `${list.count}.` : '-'} `;
    } else if (name === 'br') {
      output += '\n';
    } else if (name === 'hr') {
      breakBlock();
    } else if (name === 'strong' || name === 'b') {
      output += '**';
    } else if (name === 'em' || name === 'i') {
      output += '*';
    } else if (name === 'code' && !preformatted) {
      output += '`';
    } else if (name === 'a') {
      if (!closing) {
        const href = safeHref(attributes);
        links.push(href);
        if (href) output += '[';
      } else {
        const href = links.pop();
        if (href) output += `](${href})`;
      }
    } else if (name === 'td' || name === 'th') {
      output += closing ? ' | ' : '';
    } else if (BLOCKS.has(name)) {
      breakBlock();
      if (name === 'ul' || name === 'ol') {
        if (closing) lists.pop();
        else lists.push({ ordered: name === 'ol', count: 0 });
      }
      if (name === 'pre') {
        output += closing ? '' : '```\n';
        if (closing) output = `${output.trimEnd()}\n\`\`\`\n\n`;
        preformatted = !closing;
      }
    }
  }
  return output
    .replaceAll(/\n{3,}/g, '\n\n')
    .replaceAll(/[ \t]+\n/g, '\n')
    .trim();
}
