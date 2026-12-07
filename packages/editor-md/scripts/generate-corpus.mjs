// Generates the Markdown round-trip corpus (200 files) and the 1,000-line
// latency document for the M0 editor spike. The output is deterministic: the
// same seed always gives the same bytes, so the files can be committed and
// regenerated without noise.
//
// Usage: node scripts/generate-corpus.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const corpusDir = join(root, 'fixtures', 'corpus');
const perfDir = join(root, 'fixtures', 'perf');
const FILE_COUNT = 200;

/** Small seeded PRNG (mulberry32), so output does not depend on Math.random. */
function createRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  };
}

const WORDS = [
  'harbor',
  'lantern',
  'meadow',
  'copper',
  'signal',
  'river',
  'pocket',
  'garden',
  'thread',
  'window',
  'pebble',
  'orbit',
  'cedar',
  'market',
  'canvas',
  'ladder',
  'falcon',
  'velvet',
  'engine',
  'island',
  'marble',
  'nickel',
  'quarry',
  'saddle',
  'timber',
  'useful',
  'valley',
  'wander',
  'yellow',
  'zephyr',
  'basket',
  'circle',
  'drift',
  'ember',
  'fabric',
  'glacier',
  'hollow',
  'indigo',
  'jungle',
  'kettle',
  'lemon',
  'mirror',
  'needle',
  'oyster',
  'parcel',
  'quiet',
  'ribbon',
  'silver',
  'tunnel',
  'umber',
  'vessel',
  'walnut',
  'atlas',
  'beacon',
];
const CJK = [
  '今日は良い天気です。',
  '会議は午後三時に始まります。',
  '这个文件包含中文段落。',
  '我们明天去图书馆看书。',
  '한국어 문장도 포함되어 있습니다.',
  '設定を保存してから再起動してください。',
];
const RTL = [
  'هذه جملة عربية قصيرة للاختبار.',
  'المحرر يحفظ الملفات تلقائيا.',
  'זהו משפט בעברית לבדיקה.',
  'הקובץ נשמר בהצלחה.',
];
const EMOJI = ['🚀', '🎉', '👩‍💻', '🇬🇭', '👍🏽', '🧪', '✅', '❤️'];
const LANGS = ['js', 'ts', 'python', 'rust', 'go', 'bash', 'json', 'yaml', 'sql', 'c'];

function words(rng, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(rng.pick(WORDS));
  return out.join(' ');
}

function sentence(rng, min = 5, max = 12) {
  const text = words(rng, rng.int(min, max));
  return text.charAt(0).toUpperCase() + text.slice(1) + '.';
}

function inlineRich(rng) {
  const w = () => words(rng, rng.int(1, 3));
  const options = [
    () => `*${w()}*`,
    () => `_${w()}_`,
    () => `**${w()}**`,
    () => `__${w()}__`,
    () => `***${w()}***`,
    () => `~~${w()}~~`,
    () => `\`${rng.pick(WORDS)}()\``,
    () => `\`\`a \` tick\`\``,
    () => `snake_case_${rng.pick(WORDS)}`,
    () => `*${w()} **${w()}** ${w()}*`,
  ];
  return rng.pick(options)();
}

function richParagraph(rng) {
  const parts = [];
  const count = rng.int(3, 6);
  for (let i = 0; i < count; i++) {
    parts.push(rng.chance(0.5) ? inlineRich(rng) : words(rng, rng.int(2, 6)));
  }
  return parts.join(' ') + '.';
}

const counters = { ref: 0, note: 0 };

const snippets = {
  atxHeading(rng) {
    const level = rng.int(1, 6);
    const hashes = '#'.repeat(level);
    const closing = rng.chance(0.2) ? ` ${hashes}` : '';
    return `${hashes} ${sentence(rng, 2, 5).slice(0, -1)}${closing}`;
  },
  setextHeading(rng) {
    const text = sentence(rng, 2, 5).slice(0, -1);
    const char = rng.pick(['=', '-']);
    return `${text}\n${char.repeat(rng.int(3, text.length))}`;
  },
  emphasis(rng) {
    return richParagraph(rng);
  },
  bulletList(rng) {
    const marker = rng.pick(['-', '*', '+']);
    const lines = [];
    const count = rng.int(2, 5);
    for (let i = 0; i < count; i++) {
      lines.push(`${marker} ${words(rng, rng.int(2, 6))}`);
      if (rng.chance(0.4)) {
        const inner = rng.pick(['-', '*', '+']);
        const n = rng.int(1, 3);
        for (let j = 0; j < n; j++) lines.push(`  ${inner} ${words(rng, rng.int(2, 5))}`);
      }
    }
    return lines.join('\n');
  },
  looseList(rng) {
    const marker = rng.pick(['-', '*']);
    const items = [];
    const count = rng.int(2, 4);
    for (let i = 0; i < count; i++) {
      let item = `${marker} ${sentence(rng)}`;
      if (rng.chance(0.5)) item += `\n\n  ${sentence(rng)}`;
      items.push(item);
    }
    return items.join('\n\n');
  },
  orderedList(rng) {
    const delim = rng.pick(['.', ')']);
    const start = rng.pick([1, 1, 3, 10]);
    const sameNumber = rng.chance(0.25);
    const lines = [];
    const count = rng.int(2, 5);
    for (let i = 0; i < count; i++) {
      const n = sameNumber ? start : start + i;
      lines.push(`${n}${delim} ${words(rng, rng.int(2, 6))}`);
      if (rng.chance(0.3)) {
        const pad = ' '.repeat(String(n).length + 2);
        lines.push(`${pad}1${delim} ${words(rng, rng.int(2, 4))}`);
      }
    }
    return lines.join('\n');
  },
  taskList(rng) {
    const marker = rng.pick(['-', '*']);
    const lines = [];
    const count = rng.int(2, 5);
    for (let i = 0; i < count; i++) {
      const box = rng.chance(0.5) ? '[x]' : '[ ]';
      lines.push(`${marker} ${box} ${words(rng, rng.int(2, 5))}`);
      if (rng.chance(0.25)) lines.push(`  ${marker} [ ] ${words(rng, rng.int(2, 4))}`);
    }
    return lines.join('\n');
  },
  listWithBlocks(rng) {
    const lang = rng.pick(LANGS);
    return [
      `1. ${sentence(rng)}`,
      '',
      '   ```' + lang,
      `   let ${rng.pick(WORDS)} = ${rng.int(1, 99)};`,
      '   ```',
      '',
      `2. ${sentence(rng)}`,
      '',
      `   > ${sentence(rng)}`,
    ].join('\n');
  },
  blockquote(rng) {
    const lines = [`> ${sentence(rng)}`];
    if (rng.chance(0.4)) lines.push(sentence(rng));
    if (rng.chance(0.5)) lines.push('>', `> > ${sentence(rng)}`);
    if (rng.chance(0.4)) lines.push('>', `> - ${words(rng, 3)}`, `> - ${words(rng, 3)}`);
    return lines.join('\n');
  },
  fencedCode(rng) {
    const lang = rng.pick(LANGS);
    const fence = rng.pick(['```', '```', '~~~', '````']);
    const body = [
      `function ${rng.pick(WORDS)}(a, b) {`,
      `  // ${words(rng, 4)} *not emphasis* _nor this_`,
      '  return a <= b && b >= 0 ? `${a}` : "\\\\";',
      '}',
    ];
    if (fence === '````') body.push('```', 'nested fence text', '```');
    const info = rng.chance(0.2) ? `${lang} title="${rng.pick(WORDS)}.${lang}"` : lang;
    return `${fence}${info}\n${body.join('\n')}\n${fence}`;
  },
  indentedCode(rng) {
    return [
      `    $ ${rng.pick(WORDS)} --flag=${rng.int(1, 9)}`,
      `    output: *${rng.pick(WORDS)}*`,
      '    <tag> & [brackets]',
    ].join('\n');
  },
  table(rng) {
    const cols = rng.int(2, 4);
    const aligns = [];
    for (let i = 0; i < cols; i++) aligns.push(rng.pick(['---', ':--', '--:', ':-:']));
    const cell = () =>
      rng.pick([
        words(rng, rng.int(1, 3)),
        `\`${rng.pick(WORDS)}\``,
        `**${rng.pick(WORDS)}**`,
        String(rng.int(0, 9999)),
        'a \\| b',
        '',
      ]);
    const header = [];
    for (let i = 0; i < cols; i++) header.push(rng.pick(WORDS));
    const rows = [`| ${header.join(' | ')} |`, `| ${aligns.join(' | ')} |`];
    const count = rng.int(1, 4);
    for (let r = 0; r < count; r++) {
      const cells = [];
      for (let i = 0; i < cols; i++) cells.push(cell());
      rows.push(`| ${cells.join(' | ')} |`);
    }
    return rows.join('\n');
  },
  links(rng) {
    counters.ref++;
    const id = `ref-${counters.ref}`;
    const host = `${rng.pick(WORDS)}.example.org`;
    return [
      `See [${words(rng, 2)}](https://${host}/a "${rng.pick(WORDS)}") and`,
      `[${words(rng, 2)}][${id}], also [${id}][] and <https://${host}/auto>.`,
      `Mail <team@${host}> or visit https://${host}/bare today.`,
      '',
      `[${id}]: https://${host}/ref "Reference ${counters.ref}"`,
    ].join('\n');
  },
  images(rng) {
    counters.ref++;
    const id = `img-${counters.ref}`;
    return [
      `![${words(rng, 2)}](assets/${rng.pick(WORDS)}.png)`,
      `![${words(rng, 2)}](assets/${rng.pick(WORDS)}.jpg "${rng.pick(WORDS)}") and ![ref][${id}]`,
      '',
      `[${id}]: assets/${rng.pick(WORDS)}.svg`,
    ].join('\n');
  },
  htmlBlock(rng) {
    return rng.pick([
      () => `<div class="note">\n  <p>${words(rng, 4)}</p>\n</div>`,
      () => `<details>\n<summary>${words(rng, 2)}</summary>\n\n${sentence(rng)}\n\n</details>`,
      () => `<!-- ${words(rng, 5)} -->`,
      () => `<table>\n  <tr><td>${rng.pick(WORDS)}</td></tr>\n</table>`,
    ])();
  },
  inlineHtml(rng) {
    return `Press <kbd>Ctrl</kbd>+<kbd>${rng.pick(['S', 'K', 'P'])}</kbd> for H<sub>2</sub>O and x<sup>2</sup>, then <span class="hint">${words(rng, 2)}</span>.`;
  },
  hardBreaks(rng) {
    return `${sentence(rng)}  \n${sentence(rng)}\\\n${sentence(rng)}`;
  },
  rules(rng) {
    return `${sentence(rng)}\n\n${rng.pick(['---', '***', '___', '- - -', '* * *', '-----'])}\n\n${sentence(rng)}`;
  },
  footnotes(rng) {
    counters.note++;
    const a = `n${counters.note}`;
    const b = `${rng.pick(WORDS)}-${counters.note}`;
    return [
      `${sentence(rng)}[^${a}] ${sentence(rng)}[^${b}]`,
      '',
      `[^${a}]: ${sentence(rng)}`,
      `[^${b}]: ${sentence(rng)}`,
      '',
      `    ${sentence(rng)}`,
    ].join('\n');
  },
  math(rng) {
    const forms = [
      'E = mc^2',
      '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
      'a_1 * b_2 + a_{n} * b_{n}',
      '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
      '\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}',
    ];
    const block = rng.pick(forms);
    const inline = rng.pick(['x_i^2', '\\alpha + \\beta', 'a*b*c', '\\{x \\mid x > 0\\}']);
    return [`The value $${inline}$ costs $5 and $6 in total.`, '', '$$', block, '$$'].join('\n');
  },
  mermaid(rng) {
    const a = rng.pick(WORDS);
    const b = rng.pick(WORDS);
    return rng.pick([
      () =>
        `\`\`\`mermaid\ngraph TD\n  A[${a}] --> B{${b}?}\n  B -->|yes| C[done]\n  B -->|no| A\n\`\`\``,
      () =>
        `\`\`\`mermaid\nsequenceDiagram\n  participant ${a}\n  ${a}->>Server: request *data*\n  Server-->>${a}: 200_OK\n\`\`\``,
    ])();
  },
  escapes(rng) {
    return `Literal \\*stars\\*, \\_underscores\\_, \\# hash, \\[brackets\\], back\\\\slash, \\\`tick\\\`, 1\\. not a list, &amp; &copy; &#35; ${rng.pick(WORDS)}.`;
  },
  unicode(rng) {
    return [
      `${rng.pick(CJK)}${rng.pick(CJK)}`,
      '',
      rng.pick(RTL),
      '',
      `${words(rng, 3)} ${rng.pick(EMOJI)} ${rng.pick(EMOJI)} café naïve é ${rng.pick(EMOJI)}`,
      '',
      `**${rng.pick(CJK).slice(0, 4)}**と*強調*を混ぜる。`,
    ].join('\n');
  },
  longLine(rng) {
    const parts = [];
    while (parts.join(' ').length < 2400)
      parts.push(rng.chance(0.1) ? inlineRich(rng) : rng.pick(WORDS));
    return parts.join(' ') + '.';
  },
  trailingWhitespace(rng) {
    return `${sentence(rng)} \n${sentence(rng)}\t\n${sentence(rng)}   `;
  },
};

const KINDS = Object.keys(snippets);

function buildFile(index) {
  const rng = createRng(0x6b656e74 + index * 7919);
  const focus = KINDS[index % KINDS.length];
  const blocks = [`# Corpus file ${index + 1}: ${focus}`];
  const focusCount = rng.int(2, 3);
  for (let i = 0; i < focusCount; i++) {
    blocks.push(snippets[focus](rng));
    if (rng.chance(0.6)) blocks.push(richParagraph(rng));
  }
  const extra = rng.int(2, 5);
  for (let i = 0; i < extra; i++) blocks.push(snippets[rng.pick(KINDS)](rng));

  const gap = index % 23 === 0 ? '\n\n\n' : '\n\n';
  let text = blocks.join(gap);
  text += index % 17 === 5 ? '' : '\n';
  if (index % 10 === 3) text = text.replace(/\n/g, '\r\n');
  return text;
}

function buildPerfDocument() {
  const rng = createRng(0x70657266);
  const lines = ['# Latency document', ''];
  let section = 0;
  while (lines.length < 1000) {
    section++;
    lines.push(`## Section ${section}`, '');
    lines.push(richParagraph(rng), '');
    lines.push(...snippets.table(rng).split('\n'), '');
    lines.push(...snippets.math(rng).split('\n'), '');
    lines.push(...snippets.mermaid(rng).split('\n'), '');
    lines.push(...snippets.bulletList(rng).split('\n'), '');
    lines.push(...snippets.fencedCode(rng).split('\n'), '');
  }
  return lines.slice(0, 1000).join('\n') + '\n';
}

mkdirSync(corpusDir, { recursive: true });
for (const name of readdirSync(corpusDir)) {
  if (name.endsWith('.md')) rmSync(join(corpusDir, name));
}
for (let i = 0; i < FILE_COUNT; i++) {
  const name = `${String(i + 1).padStart(3, '0')}.md`;
  writeFileSync(join(corpusDir, name), buildFile(i));
}
mkdirSync(perfDir, { recursive: true });
writeFileSync(join(perfDir, 'large-1000.md'), buildPerfDocument());
console.log(
  `Wrote ${FILE_COUNT} corpus files to ${corpusDir} and the latency document to ${perfDir}`,
);
