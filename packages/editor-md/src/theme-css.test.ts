import { describe, expect, it } from 'vitest';
import { sanitizeThemeCss, scopeThemeCss } from './theme-css';

describe('sanitizeThemeCss', () => {
  it('keeps ordinary rules', () => {
    const css = 'h1 { color: #fff; font-weight: 600; }';
    expect(sanitizeThemeCss(css).replace(/\s+/g, ' ').trim()).toBe(css);
  });

  it('removes imports', () => {
    const out = sanitizeThemeCss(
      '@import url("https://x.test/a.css");\n@import "b.css";\np { color: red }',
    );
    expect(out).not.toContain('@import');
    expect(out).not.toContain('x.test');
    expect(out).toContain('p { color: red }');
  });

  it('blocks remote and file URLs but keeps data URLs', () => {
    const out = sanitizeThemeCss(
      'a { background: url(https://x.test/i.png) } b { background: URL( "file:///etc/x" ) } c { background: url(data:image/png;base64,AAAA) } d { background: image-set("x.png" 1x) }',
    );
    expect(out).not.toMatch(/x\.test|file:|x\.png/);
    expect(out).toContain('url(data:image/png;base64,AAAA)');
  });

  it('does not let escapes spell url(', () => {
    const out = sanitizeThemeCss('a { background: u\\72l(https://x.test/i.png) }');
    expect(out).not.toContain('\\');
    expect(out).not.toMatch(/url\(/i);
  });

  it('keeps braces balanced so the scope cannot be closed', () => {
    const out = sanitizeThemeCss('} body { color: red } a { color: blue');
    const opened = (out.match(/{/g) ?? []).length;
    const closed = (out.match(/}/g) ?? []).length;
    expect(opened).toBe(closed);
    expect(out.trim().startsWith('}')).toBe(false);
  });

  it('keeps url text inside strings and comments harmless', () => {
    const out = sanitizeThemeCss('a::before { content: "url(x)" } /* url(https://x.test) */');
    expect(out).toContain('"url(x)"');
    expect(out).not.toContain('x.test');
  });
});

describe('scopeThemeCss', () => {
  it('wraps the rules in a scope for the Markdown tab excluding bars and errors', () => {
    expect(scopeThemeCss('p { color: red }')).toBe(
      '@scope (.kd-markdown) to (.kd-md-bar, .kd-md-error) {\np { color: red }\n}\n',
    );
  });
});
