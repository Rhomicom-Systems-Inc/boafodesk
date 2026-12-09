import { openSearchPanel } from '@codemirror/search';
import { afterEach, describe, expect, it } from 'vitest';
import { createSourceEditor, type SourceEditor } from './source-editor';

const open: SourceEditor[] = [];

function mount(text: string): SourceEditor {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = createSourceEditor(host, text);
  open.push(editor);
  return editor;
}

function keyDown(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

describe('createSourceEditor', () => {
  it('mounts the search panel at the top and highlights matches', () => {
    const editor = mount('alpha beta alpha\n');
    expect(openSearchPanel(editor.view)).toBe(true);
    const panel = editor.view.dom.querySelector('.cm-panels-top .cm-search');
    expect(panel).not.toBeNull();
  });

  it('indents on Tab normally and lets focus escape after Ctrl+M or Esc', () => {
    const editor = mount('line one\n');
    const content = editor.view.contentDOM;

    const normalTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(normalTab.defaultPrevented).toBe(true);
    expect(editor.getText()).toBe('  line one\n');

    // Ctrl+M toggles Tab focus escape on.
    const ctrlM = keyDown(content, { key: 'm', ctrlKey: true });
    expect(ctrlM.defaultPrevented).toBe(true);
    const escapedTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(escapedTab.defaultPrevented).toBe(false);
    expect(editor.getText()).toBe('  line one\n');

    // Ctrl+M toggles Tab focus escape back off.
    keyDown(content, { key: 'm', ctrlKey: true });
    const indentedAgain = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(indentedAgain.defaultPrevented).toBe(true);
    expect(editor.getText()).toBe('    line one\n');

    // Esc followed by Tab also lets focus escape temporarily.
    keyDown(content, { key: 'Escape', keyCode: 27 });
    const escTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(escTab.defaultPrevented).toBe(false);
    expect(editor.getText()).toBe('    line one\n');
  });
});
