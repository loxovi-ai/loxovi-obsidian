// Sentence splitting without regex lookbehind: lookbehind is a syntax error on
// iOS before 16.4, which would stop the whole plugin from loading on those
// phones. Each function returns exactly what the old lookbehind split returned
// (tests/split.test.ts compares them on many inputs).

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/u.test(c);

/**
 * Same as `text.split(/(?<=[。！？!?；;]|[.](?=\s)|\n)/u)`: cut after
 * 。！？!?；; and newlines, and after "." when whitespace follows.
 */
export function splitParagraphSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text[i];
    if ('。！？!?；;\n'.includes(c) || (c === '.' && isSpace(text[i + 1]))) { out.push(text.slice(start, i + 1)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out;
}

/**
 * Same as `line.split(/(?<=[。！？!?])|(?<=[.;；])\s+/u)`: cut after 。！？!?,
 * and after .;； when whitespace follows (that whitespace is dropped).
 */
export function splitLineSentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i];
    if ('。！？!?'.includes(c)) { out.push(line.slice(start, i + 1)); start = i + 1; continue; }
    if ('.;；'.includes(c) && isSpace(line[i + 1])) {
      let j = i + 1;
      while (j < line.length && isSpace(line[j])) j++;
      out.push(line.slice(start, i + 1)); start = j; i = j - 1;
    }
  }
  out.push(line.slice(start));
  return out;
}
