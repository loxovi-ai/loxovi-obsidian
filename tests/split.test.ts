import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLineSentences, splitParagraphSentences } from '../src/split';

// The regexes these functions replace (lookbehind is fine in Node, not on iOS < 16.4).
const oldParagraph = (s: string) => s.split(/(?<=[。！？!?；;]|[.](?=\s)|\n)/u);
const oldLine = (s: string) => s.split(/(?<=[。！？!?])|(?<=[.;；])\s+/u);

const samples = ['', '.', ' ', '\n', 'a', 'a. b', 'a.b', 'a.  b', 'a. ', 'a.\n', 'a!b', '!!', '!. b', 'a;\tb', 'a； b', '我们先过一下。用户一直在要原文！真的？',
  'Hi. Bye.', 'x. y', 'e.g. this', '😀. 😀!😀', 'end;', '\n\n.\n', 'a .b', '. . .', 'one. two; three； four。five'];

test('sentence splitters match the old lookbehind regexes exactly', () => {
  const alphabet = ['a', 'b', ' ', '\t', '\n', '　', '.', '!', '?', ';', '；', '。', '！', '？', '😀', ' ', ','];
  let seed = 42;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const inputs = [...samples];
  for (let i = 0; i < 20000; i++) inputs.push(Array.from({ length: rand(14) }, () => alphabet[rand(alphabet.length)]).join(''));
  for (const s of inputs) {
    assert.deepEqual(splitParagraphSentences(s), oldParagraph(s), JSON.stringify(s));
    assert.deepEqual(splitLineSentences(s), oldLine(s), JSON.stringify(s));
  }
});

test('asText: strings and numbers as before, objects never become "[object Object]"', async () => {
  const { asText } = await import('../src/parse');
  assert.equal(asText('completed'), 'completed');
  assert.equal(asText(12), '12');
  assert.equal(asText(undefined), '');
  assert.equal(asText(null), '');
  assert.equal(asText({ a: 1 }), '');
});
