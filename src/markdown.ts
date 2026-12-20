// Escaping for text that must render literally in Obsidian Markdown.
// Transcripts, speaker names and titles are untrusted: they may contain
// wikilinks, embeds, HTML, math, comments, tags, highlights or block refs.

const MARKER = /<!--\s*loxovi:/gi;

/** Neutralise our ownership comments inside server Markdown (summaries). */
export function neutralizeMarkers(text: string): string {
  return text.replace(MARKER, '&lt;!-- loxovi:');
}

/** Backslash-escape every inline construct Obsidian recognises. Single line. */
export function escapeInline(text: string): string {
  return text
    .replace(/[\r\n\t\f\v\u2028\u2029]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|$^~=%#]/g, ch => `\\${ch}`);
}

/**
 * One paragraph of literal text: whitespace collapsed, inline constructs
 * escaped, and block syntax at the start of the line (#, >, -, +, *, 1.)
 * disarmed so it cannot become a heading, quote, list or rule.
 */
export function escapeParagraph(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const escaped = escapeInline(collapsed);
  return escaped
    .replace(/^([-+])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

/** A YAML double-quoted scalar (JSON strings are valid YAML). */
export const yamlString = (value: string): string => JSON.stringify(value);
export const yamlList = (values: string[]): string => `[${values.map(yamlString).join(', ')}]`;

/** Wikilink alias text cannot contain ], |, or newlines. */
export function linkAlias(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[[\]|#^]/g, ' ').replace(/\s+/g, ' ').trim();
}
