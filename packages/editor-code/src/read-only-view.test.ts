import { afterEach, describe, expect, it } from 'vitest';
import { createReadOnlyView, type ReadOnlyView } from './read-only-view';

let view: ReadOnlyView | null = null;
let host: HTMLElement | null = null;

function mount(text: string, fileName: string | null = null): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  view = createReadOnlyView(host, { text, fileName, ariaLabel: 'Response body' });
  return host;
}

afterEach(() => {
  view?.destroy();
  view = null;
  host?.remove();
  host = null;
});

describe('createReadOnlyView', () => {
  it('shows the text and is not editable', () => {
    const element = mount('line one\nline two');
    expect(element.textContent).toContain('line one');
    const content = element.querySelector<HTMLElement>('.cm-content')!;
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(content.getAttribute('aria-label')).toBe('Response body');
  });

  it('never turns text into elements', () => {
    const element = mount('<img src=x onerror="window.hacked=1"><script>1</script>');
    expect(element.querySelector('.cm-content img, .cm-content script')).toBeNull();
    expect(element.textContent).toContain('<img src=x');
  });

  it('replaces the text and removes the view on destroy', () => {
    const element = mount('first', 'body.json');
    view!.setText('second', null);
    expect(element.textContent).toContain('second');
    expect(element.textContent).not.toContain('first');
    view!.destroy();
    expect(element.querySelector('.cm-editor')).toBeNull();
  });
});
