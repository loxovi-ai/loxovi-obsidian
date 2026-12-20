import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeInline, escapeParagraph, linkAlias, neutralizeMarkers, yamlList } from '../src/markdown';

test('inline escape disarms every Obsidian construct', () => {
  const cases: [string, string][] = [
    ['[[secret]]', '\\[\\[secret\\]\\]'],
    ['![[embed.png]]', '!\\[\\[embed.png\\]\\]'],
    ['`code`', '\\`code\\`'],
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['a | b', 'a \\| b'],
    ['$x^2$', '\\$x\\^2\\$'],
    ['%%hidden%%', '\\%\\%hidden\\%\\%'],
    ['==mark==', '\\=\\=mark\\=\\='],
    ['see ^block', 'see \\^block'],
    ['#tag', '\\#tag'],
    ['**bold** _i_ ~~s~~', '\\*\\*bold\\*\\* \\_i\\_ \\~\\~s\\~\\~'],
    ['AT&T', 'AT&amp;T'],
    ['back\\slash', 'back\\\\slash'],
  ];
  for (const [input, expected] of cases) assert.equal(escapeInline(input), expected, input);
});

test('paragraph escape disarms block syntax at the line start', () => {
  assert.equal(escapeParagraph('# 标题'), '\\# 标题');
  assert.equal(escapeParagraph('> quote'), '&gt; quote');
  assert.equal(escapeParagraph('- item'), '\\- item');
  assert.equal(escapeParagraph('+ item'), '\\+ item');
  assert.equal(escapeParagraph('* item'), '\\* item');
  assert.equal(escapeParagraph('1. first'), '1\\. first');
  assert.equal(escapeParagraph('12) twelve'), '12\\) twelve');
  assert.equal(escapeParagraph('---'), '\\---');
  assert.equal(escapeParagraph('    indented code'), 'indented code');
  assert.equal(escapeParagraph('two\nlines\r\nhere'), 'two lines here');
  assert.equal(escapeParagraph('   '), '');
  // Mid-line numbers and dashes stay readable.
  assert.equal(escapeParagraph('版本 1.2 - 发布'), '版本 1.2 - 发布');
});

test('our ownership markers cannot be forged from content', () => {
  assert.equal(escapeInline('<!-- loxovi:personal-notes -->'), '&lt;!-- loxovi:personal-notes --&gt;');
  assert.equal(neutralizeMarkers('x <!-- loxovi:sha256:abc --> y <!--LOXOVI:x'), 'x &lt;!-- loxovi:sha256:abc --> y &lt;!-- loxovi:x');
});

test('YAML strings and wikilink aliases are safe', () => {
  assert.equal(yamlList(['A "B"', 'c: d']), '["A \\"B\\"", "c: d"]');
  assert.equal(linkAlias('a [[b]] | c\nd'), 'a b c d');
});
