/** Makes a text safe inside HTML. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Renders bold, italics and web links of an already escaped line. */
function inline(escaped: string): string {
  return escaped
    .replaceAll(
      /\[([^\][]{1,200})\]\((https?:\/\/[^\s()]{1,500})\)/g,
      '<a href="$2" rel="noreferrer">$1</a>',
    )
    .replaceAll(/\*\*([^*]{1,500})\*\*/g, '<strong>$1</strong>')
    .replaceAll(/(?<!\*)\*([^*\s][^*]{0,500})\*(?!\*)/g, '<em>$1</em>');
}

/** Renders paragraphs, lists, bold, italics and links. Any HTML in the text is shown as text. */
export function limitedMarkdownToHtml(markdown: string): string {
  return markdown
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/)
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const lines = block.trim().split('\n');
      const items = lines.map((line) => /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line)?.[1]);
      if (items.every((item) => item !== undefined)) {
        const tag = /^\s*\d/.test(lines[0]!) ? 'ol' : 'ul';
        return `<${tag}>${items.map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('')}</${tag}>`;
      }
      const text = lines.map((line) => inline(escapeHtml(line.replace(/^#{1,6}\s+/, ''))));
      return `<p>${text.join('<br>')}</p>`;
    })
    .join('\n');
}
