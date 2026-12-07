import { describe, expect, it } from 'vitest';
import { BLOCKED_REMOTE_ATTR, sanitizeHtml, sanitizeSvg } from './sanitize';

function clean(
  html: string,
  remoteAllowed = false,
  documentPath: string | null = '/docs/n.md',
): string {
  const holder = document.createElement('div');
  holder.append(sanitizeHtml(html, { documentPath, remoteAllowed }));
  return holder.innerHTML;
}

describe('sanitizeHtml', () => {
  it('removes scripts, handlers, frames, forms and styles', () => {
    const out = clean(
      '<b onclick="x()">b</b><script>x()</script><iframe src="https://x.test"></iframe><form><input></form><style>p{}</style><p style="color:red">p</p>',
    );
    expect(out).toBe('<b>b</b><p>p</p>');
  });

  it('removes javascript links and makes links safe', () => {
    expect(clean('<a href="javascript:alert(1)">x</a>')).toBe('<a rel="noopener noreferrer">x</a>');
    expect(clean('<a href="https://x.test" target="_blank">x</a>')).toBe(
      '<a href="https://x.test" rel="noopener noreferrer">x</a>',
    );
  });

  it('points local images at the local file URL', () => {
    expect(clean('<img src="img/a.png" alt="a">')).toBe(
      '<img src="kd-file://local/docs/img/a.png" alt="a">',
    );
  });

  it('blocks remote images unless allowed', () => {
    expect(clean('<img src="https://x.test/a.png">')).toBe(
      `<img ${BLOCKED_REMOTE_ATTR}="https://x.test/a.png">`,
    );
    expect(clean('<img src="https://x.test/a.png">', true)).toBe(
      '<img src="https://x.test/a.png" referrerpolicy="no-referrer">',
    );
  });

  it('drops attributes that load resources another way', () => {
    expect(clean('<img srcset="https://x.test/a.png 2x" src="a.png">', false, null)).toBe('<img>');
    expect(
      clean('<table background="https://x.test/b.png"><tbody><tr><td>x</td></tr></tbody></table>'),
    ).not.toContain('x.test');
  });

  it('does not let a data attribute through', () => {
    expect(clean(`<img ${BLOCKED_REMOTE_ATTR}="https://x.test/a.png">`, true)).toBe('<img>');
  });
});

describe('sanitizeSvg', () => {
  function svg(markup: string): Element {
    const holder = document.createElement('div');
    holder.append(sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`));
    return holder;
  }

  it('cleans style sheets so they load nothing', () => {
    const out = svg(
      '<style>@import "https://t.test/a.css"; #a { fill: red; background: url(https://t.test/p.png) }</style><rect id="a"/>',
    );
    const css = out.querySelector('style')?.textContent ?? '';
    expect(css).toContain('fill: red');
    expect(css).not.toMatch(/url\(|@import|t\.test/);
  });

  it('removes scripts, HTML islands and links that leave the SVG', () => {
    const out = svg(
      '<script>x()</script><foreignObject><div>html</div></foreignObject>' +
        '<image href="https://t.test/p.png"/><path marker-end="url(#arrow)"/><a href="https://t.test">x</a>' +
        '<rect fill="url(#g)" style="fill: url(https://t.test/p.png)" filter="url(https://t.test/f.svg#f)"/>',
    );
    expect(out.querySelector('script, foreignObject')).toBeNull();
    expect(out.innerHTML).not.toContain('html');
    expect(out.querySelector('image')?.hasAttribute('href')).toBe(false);
    expect(out.querySelector('path')?.getAttribute('marker-end')).toBe('url(#arrow)');
    expect(out.querySelector('a')?.hasAttribute('href')).toBe(false);
    const rect = out.querySelector('rect')!;
    expect(rect.getAttribute('fill')).toBe('url(#g)');
    expect(rect.hasAttribute('filter')).toBe(false);
    expect(rect.getAttribute('style')).not.toContain('t.test');
  });
});
