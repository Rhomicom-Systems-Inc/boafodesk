import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TREE_VIEW_MAX_NODES, TREE_VIEW_MAX_XML_NODES } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { parseJson } from './json-parse';
import { NodeKind, nameOf, valueOf } from './tree-model';
import { COPY_LIMIT, copyValue, pathOf, resolvePath } from './tree-paths';
import { parseXml } from './xml-parse';

const FIXTURES = join(__dirname, 'fixtures');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, name)));

function find(model: NonNullable<ReturnType<typeof parseXml>['model']>, path: string): number {
  const id = resolvePath(model, path);
  expect(id, path).toBeGreaterThan(0);
  return id;
}

describe('parseXml', () => {
  it('builds elements, attributes, text, CDATA, comments and instructions', () => {
    const xml = [
      '<?xml version="1.0"?>',
      '<root xmlns="urn:x" id="r">',
      '  <!-- note -->',
      '  <item id="1">one</item>',
      '  <item id="2"><![CDATA[a < b]]></item>',
      '  <?target data?>',
      '</root>',
    ].join('\n');
    const result = parseXml(enc(xml));
    expect(result.issues).toEqual([]);
    const model = result.model!;
    const root = find(model, '/root');
    expect(model.kind[root]).toBe(NodeKind.Element);
    expect(valueOf(model, root)).toBe('urn:x');
    // Two attributes-like entries: xmlns and id, then comment, two items, instruction.
    expect(model.childCount[root]).toBe(6);
    expect(valueOf(model, find(model, '/root/@id'))).toBe('r');
    expect(valueOf(model, find(model, '/root/item[1]/text()'))).toBe('one');
    const cdata = find(model, '/root/item[2]/text()');
    expect(model.kind[cdata]).toBe(NodeKind.CData);
    expect(valueOf(model, cdata)).toBe('a < b');
    expect(model.kind[find(model, '/root/comment()')]).toBe(NodeKind.Comment);
    expect(nameOf(model, find(model, "/root/processing-instruction('target')"))).toBe('target');
  });

  it('gives 1-based lines and columns', () => {
    const model = parseXml(enc('<a>\n  <b>\n    text\n  </b>\n</a>')).model!;
    expect(model.line[find(model, '/a/b')]).toBe(2);
    expect(model.column[find(model, '/a/b')]).toBe(3);
    expect(model.line[find(model, '/a/b/text()')]).toBe(3);
  });

  it('locates CDATA at its opening line', () => {
    const model = parseXml(enc('<a>\n<![CDATA[x\ny]]></a>')).model!;
    expect(model.line[find(model, '/a/text()')]).toBe(2);
  });

  it('puts position indexes in paths only for repeated names', () => {
    const model = parseXml(enc('<r><i/><i/><j/></r>')).model!;
    const ids = [1, 2, 3, 4].map((n) => pathOf(model, n));
    expect(ids).toEqual(['/r', '/r/i[1]', '/r/i[2]', '/r/j']);
  });

  it('reports the first fatal error with the warnings before it, and no tree', () => {
    const result = parseXml(fixture('not-well-formed.xml'));
    expect(result.model).toBeNull();
    const errors = result.issues.filter((i) => i.severity === 'error');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0]!.line).toBe(7);
  });

  it('stops at the node cap', () => {
    const result = parseXml(enc('<r><a/><a/><a/><a/><a/></r>'), 3);
    expect(result.tooLarge).toBe(true);
    expect(result.model).toBeNull();
  });

  it('counts attributes and text toward the cap, which the markup pre-count does not', () => {
    // One tag, three attributes and one text node: five nodes with the document, one tag in the pre-count.
    const result = parseXml(enc('<r a="1" b="2" c="3">t</r>'), 4);
    expect(result.tooLarge).toBe(true);
    expect(result.maxNodes).toBe(4);
    expect(parseXml(enc('<r a="1" b="2" c="3">t</r>'), 6).model).not.toBeNull();
  });

  it('uses the XML node cap by default and reports it', () => {
    expect(parseXml(enc('<r/>')).maxNodes).toBe(TREE_VIEW_MAX_XML_NODES);
    expect(parseJson(enc('[]'), { allowComments: false }).maxNodes).toBe(TREE_VIEW_MAX_NODES);
  });

  it('decodes UTF-16 with a byte order mark', () => {
    const result = parseXml(fixture('utf16le.xml'));
    expect(result.issues).toEqual([]);
    const model = result.model!;
    expect(valueOf(model, find(model, '/note/body/text()'))).toBe('café 世界');
    expect(valueOf(model, find(model, '/note/@lang'))).toBe('fr');
  });

  it('reads the encoding from the declaration', () => {
    const latin1 = Uint8Array.from([
      ...enc('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf'),
      0xe9,
      ...enc('</a>'),
    ]);
    const model = parseXml(latin1).model!;
    expect(valueOf(model, find(model, '/a/text()'))).toBe('café');
  });
});

describe('parseXml hostile fixtures', () => {
  it('does not expand the billion laughs entities and stays small', () => {
    const before = process.memoryUsage().heapUsed;
    const result = parseXml(fixture('billion-laughs.xml'));
    const grown = process.memoryUsage().heapUsed - before;
    expect(grown).toBeLessThan(50 * 1024 * 1024);
    const model = result.model;
    if (model) {
      const text = Array.from(model.values).join('');
      expect(text.length).toBeLessThan(1000);
    }
  });

  it('does not read a local file for an external entity', () => {
    const result = parseXml(fixture('external-entity-file.xml'));
    const text = result.model ? Array.from(result.model.values).join('') : '';
    expect(text).not.toContain('root:');
    expect(text).not.toContain('nobody');
  });

  it('keeps an external entity, DTD and XInclude as plain data', () => {
    for (const name of [
      'external-entity-http.xml',
      'external-dtd.xml',
      'xinclude.xml',
      'stylesheet.xml',
    ]) {
      const result = parseXml(fixture(name));
      const text = result.model ? Array.from(result.model.values).join('') : '';
      expect(text, name).not.toContain('root:');
    }
    const include = parseXml(fixture('xinclude.xml')).model!;
    expect(include.kind[find(include, '/doc/xi:include[1]')]).toBe(NodeKind.Element);
    const style = parseXml(fixture('stylesheet.xml')).model!;
    expect(nameOf(style, find(style, "/processing-instruction('xml-stylesheet')"))).toBe(
      'xml-stylesheet',
    );
  });
});

describe('parseJson', () => {
  const strict = { allowComments: false, maxNodes: 1000 };

  it('shows numbers as written', () => {
    const model = parseJson(enc('{"big": 12345678901234567890, "f": 1.50e3}'), strict).model!;
    expect(valueOf(model, resolvePath(model, '$.big'))).toBe('12345678901234567890');
    expect(valueOf(model, resolvePath(model, '$.f'))).toBe('1.50e3');
  });

  it('flags repeated keys', () => {
    const result = parseJson(enc('{"a": 1,\n "a": 2}'), strict);
    const model = result.model!;
    const flagged = [2, 3].filter((n) => (model.flags[n]! & 1) === 1);
    expect(flagged.length).toBe(2);
    expect(result.issues.some((i) => i.severity === 'warning' && i.line === 2)).toBe(true);
  });

  it('builds paths with bracket quoting', () => {
    const model = parseJson(
      enc('{"items":[{"id":1},{"id":2},{"id":3,"x y":{"it\'s":true}}]}'),
      strict,
    ).model!;
    const id = resolvePath(model, '$.items[2].id');
    expect(valueOf(model, id)).toBe('3');
    expect(pathOf(model, id)).toBe('$.items[2].id');
    const quoted = resolvePath(model, "$.items[2]['x y']['it\\'s']");
    expect(quoted).toBeGreaterThan(0);
    expect(pathOf(model, quoted)).toBe("$.items[2]['x y']['it\\'s']");
    expect(pathOf(model, 1)).toBe('$');
  });

  it('lists comments and trailing commas as errors in strict files', () => {
    const result = parseJson(enc('{\n  // c\n  "a": [1, 2,],\n}'), strict);
    const errors = result.issues.filter((i) => i.severity === 'error');
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.some((e) => e.line === 2)).toBe(true);
    expect(errors.some((e) => e.line === 3)).toBe(true);
    expect(result.model).not.toBeNull();
  });

  it('allows comments and trailing commas in jsonc', () => {
    const result = parseJson(enc('{\n  // c\n  "a": [1, 2,], /* x */\n}'), {
      allowComments: true,
      maxNodes: 1000,
    });
    expect(result.issues).toEqual([]);
  });

  it('maps error offsets to line and column', () => {
    const result = parseJson(enc('{\n  "a": 1\n  "b": 2\n}'), strict);
    const first = result.issues.find((i) => i.severity === 'error')!;
    expect(first.line).toBe(3);
    expect(first.column).toBeGreaterThan(0);
  });

  it('stops at the node cap', () => {
    const result = parseJson(enc('[1,2,3,4,5,6]'), { allowComments: false, maxNodes: 4 });
    expect(result.tooLarge).toBe(true);
    expect(result.model).toBeNull();
  });

  it('copies a container as JSON with numbers as written', () => {
    const model = parseJson(enc('{"a":{"n":12345678901234567890}}'), strict).model!;
    const copied = copyValue(model, resolvePath(model, '$.a'));
    expect(copied.text).toContain('12345678901234567890');
    expect(copied.truncated).toBe(false);
  });

  it('copies an XML element as serialized markup with escaping and truncates leaves over COPY_LIMIT', () => {
    const xml = [
      '<root id="a&amp;&quot;b&quot;">',
      '  <empty attr="1"/>',
      '  <inline>x &lt; y &amp; z</inline>',
      '  <![CDATA[a < b]]>',
      '  <!-- note -->',
      '  <?pi arg="1"?>',
      '</root>',
    ].join('\n');
    const model = parseXml(enc(xml)).model!;
    const rootCopy = copyValue(model, find(model, '/root'));
    expect(rootCopy.truncated).toBe(false);
    expect(rootCopy.text).toBe(
      [
        '<root id="a&amp;&quot;b&quot;">',
        '  <empty attr="1"/>',
        '  <inline>x &lt; y &amp; z</inline>',
        '  <![CDATA[a < b]]>',
        '  <!-- note -->',
        '  <?pi arg="1"?>',
        '</root>',
      ].join('\n'),
    );
    expect(copyValue(model, find(model, '/root/@id'))).toEqual({
      text: 'a&"b"',
      truncated: false,
    });
    expect(copyValue(model, find(model, '/root/inline/text()'))).toEqual({
      text: 'x < y & z',
      truncated: false,
    });
    expect(copyValue(model, find(model, '/root/text()[1]'))).toEqual({
      text: 'a < b',
      truncated: false,
    });

    const huge = `<big>${'a'.repeat(COPY_LIMIT + 50)}</big>`;
    const hugeModel = parseXml(enc(huge)).model!;
    const leafCopy = copyValue(hugeModel, find(hugeModel, '/big/text()'));
    expect(leafCopy.truncated).toBe(true);
    expect(leafCopy.text).toHaveLength(COPY_LIMIT);
    const elemCopy = copyValue(hugeModel, find(hugeModel, '/big'));
    expect(elemCopy.truncated).toBe(true);
    expect(elemCopy.text).toHaveLength(COPY_LIMIT);
  });
});
