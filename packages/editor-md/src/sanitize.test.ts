import { describe, expect, it } from 'vitest';
import { BLOCKED_REMOTE_ATTR, sanitizeHtml } from './sanitize';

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
