import katex from 'katex';
import type { Node } from '@milkdown/kit/prose/model';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView, NodeView, ViewMutationRecord } from '@milkdown/kit/prose/view';
import { resolveImageSource } from '../image-path';
import { BLOCKED_REMOTE_ATTR, sanitizeHtml, sanitizeSvg } from '../sanitize';
import type { LiveFeatures } from './features';
import { renderMermaid } from './mermaid';

type GetPos = () => number | undefined;

/**
 * Renders TeX with KaTeX. Untrusted input: `trust` stays off, so no
 * links, classes or ids come from the formula. Errors are shown as text.
 */
export function renderMath(target: HTMLElement, source: string, displayMode: boolean): void {
  target.replaceChildren();
  target.classList.remove('kd-math-error');
  target.removeAttribute('title');
  try {
    katex.render(source, target, {
      displayMode,
      throwOnError: false,
      errorColor: 'var(--kd-md-error)',
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
    });
  } catch (error) {
    target.textContent = error instanceof Error ? error.message : String(error);
    target.classList.add('kd-math-error');
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const created = doc.createElement(tag);
  created.className = className;
  return created;
}

/** Mutations outside the editable content are the view's own drawing. */
function ignoreOutside(contentDOM: HTMLElement) {
  return (mutation: ViewMutationRecord): boolean =>
    mutation.type !== 'selection' && !contentDOM.contains(mutation.target);
}

/** Puts the cursor inside a block's text when its rendered part is clicked. */
function enterOnClick(target: HTMLElement, view: EditorView, getPos: GetPos): void {
  target.addEventListener('mousedown', (event) => {
    const pos = getPos();
    if (pos === undefined) return;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
    view.focus();
  });
}

/** A `$$` block: the TeX source while the cursor is in it, the formula otherwise. */
export function mathBlockView(node: Node, view: EditorView, getPos: GetPos): NodeView {
  const doc = view.dom.ownerDocument;
  const dom = element(doc, 'div', 'kd-math-block');
  const pre = element(doc, 'pre', 'kd-block-source');
  const code = doc.createElement('code');
  pre.append(code);
  const rendered = element(doc, 'div', 'kd-math-rendered');
  rendered.contentEditable = 'false';
  dom.append(pre, rendered);
  let source = node.textContent;
  renderMath(rendered, source, true);
  enterOnClick(rendered, view, getPos);
  return {
    dom,
    contentDOM: code,
    update: (next) => {
      if (next.type !== node.type) return false;
      if (next.textContent !== source) {
        source = next.textContent;
        renderMath(rendered, source, true);
      }
      return true;
    },
    ignoreMutation: ignoreOutside(code),
  };
}

/**
 * Inline `$...$` math. It is an atom, so its source is edited in a small
 * text field that opens when the node is selected (arrow keys or a
 * click) and writes back on Enter or when it loses focus.
 */
export function mathInlineView(
  initial: Node,
  view: EditorView,
  getPos: GetPos,
  features: LiveFeatures,
): NodeView {
  let node = initial;
  const doc = view.dom.ownerDocument;
  const dom = element(doc, 'span', 'kd-math-inline');
  const rendered = element(doc, 'span', 'kd-math-rendered');
  const input = element(doc, 'input', 'kd-math-input');
  input.type = 'text';
  input.spellcheck = false;
  input.setAttribute('aria-label', features.t('mathSource'));
  input.hidden = true;
  dom.append(rendered, input);
  const draw = () => renderMath(rendered, String(node.attrs['value'] ?? ''), false);
  draw();

  const leave = (side: 'before' | 'after') => {
    const pos = getPos();
    input.hidden = true;
    dom.classList.remove('kd-editing');
    if (pos === undefined) return;
    const at = side === 'before' ? pos : pos + node.nodeSize;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    view.focus();
  };
  const commit = () => {
    const pos = getPos();
    const value = input.value;
    if (pos === undefined || value === node.attrs['value']) return;
    const tr =
      value.trim() === ''
        ? view.state.tr.delete(pos, pos + node.nodeSize)
        : view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, value });
    view.dispatch(tr);
  };
  input.addEventListener('input', () => {
    input.size = Math.max(4, input.value.length + 1);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      leave('after');
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.value = String(node.attrs['value'] ?? '');
      leave('after');
    } else if (
      event.key === 'ArrowLeft' &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      event.preventDefault();
      commit();
      leave('before');
    } else if (
      event.key === 'ArrowRight' &&
      input.selectionStart === input.value.length &&
      input.selectionEnd === input.value.length
    ) {
      event.preventDefault();
      commit();
      leave('after');
    }
  });
  input.addEventListener('blur', () => {
    if (input.hidden) return;
    commit();
    input.hidden = true;
    dom.classList.remove('kd-editing');
  });

  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      const changed = next.attrs['value'] !== node.attrs['value'];
      node = next;
      if (changed) draw();
      return true;
    },
    selectNode: () => {
      dom.classList.add('kd-editing');
      input.value = String(node.attrs['value'] ?? '');
      input.hidden = false;
      input.size = Math.max(4, input.value.length + 1);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    },
    deselectNode: () => {
      if (!input.hidden) commit();
      input.hidden = true;
      dom.classList.remove('kd-editing');
    },
    stopEvent: (event) => event.target === input,
    ignoreMutation: () => true,
  };
}

/**
 * A fenced code block. Mermaid diagrams show the drawing while the
 * cursor is outside the block, and the source with the error when the
 * diagram cannot be drawn. Other code is colored by the highlight plugin.
 */
export function codeBlockView(
  initial: Node,
  view: EditorView,
  getPos: GetPos,
  features: LiveFeatures,
): NodeView {
  let node = initial;
  const doc = view.dom.ownerDocument;
  const dom = element(doc, 'div', 'kd-code-block');
  const pre = element(doc, 'pre', 'kd-block-source');
  const code = doc.createElement('code');
  pre.append(code);
  const diagram = element(doc, 'div', 'kd-mermaid');
  diagram.contentEditable = 'false';
  dom.append(pre, diagram);
  enterOnClick(diagram, view, getPos);
  let drawn: string | null = null;
  let renderToken = 0;
  let destroyed = false;

  const language = () =>
    String(node.attrs['language'] ?? '')
      .trim()
      .toLowerCase();
  const draw = (force = false) => {
    dom.dataset['language'] = language();
    if (language() !== 'mermaid') {
      dom.classList.remove('kd-diagram', 'kd-diagram-ok');
      diagram.replaceChildren();
      drawn = null;
      renderToken++;
      return;
    }
    dom.classList.add('kd-diagram');
    const source = node.textContent;
    if (!force && source === drawn) return;
    drawn = source;
    const token = ++renderToken;
    renderMermaid(source, doc).then(
      (result) => {
        if (destroyed || token !== renderToken) return;
        if ('svg' in result) {
          diagram.replaceChildren(sanitizeSvg(result.svg, doc.defaultView ?? window));
          diagram.setAttribute('role', 'img');
          diagram.setAttribute('aria-label', features.t('diagram'));
          dom.classList.add('kd-diagram-ok');
        } else {
          const message = element(doc, 'div', 'kd-render-error');
          message.textContent = features.t('diagramError', { message: result.error });
          diagram.replaceChildren(message);
          diagram.removeAttribute('role');
          diagram.removeAttribute('aria-label');
          dom.classList.remove('kd-diagram-ok');
        }
      },
      (error: unknown) => console.error('Diagram rendering failed:', error),
    );
  };
  draw();

  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (!destroyed && language() === 'mermaid') draw(true);
        })
      : null;
  observer?.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'style'],
  });

  return {
    dom,
    contentDOM: code,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      draw();
      return true;
    },
    ignoreMutation: ignoreOutside(code),
    destroy: () => {
      destroyed = true;
      observer?.disconnect();
    },
  };
}

/** A placeholder for a remote image that may not load yet, with the button that allows it. */
function remotePlaceholder(
  doc: Document,
  url: string,
  alt: string,
  features: LiveFeatures,
): HTMLElement {
  const box = element(doc, 'span', 'kd-image-placeholder');
  const label = element(doc, 'span', 'kd-image-label');
  label.textContent = features.t('remoteImageBlocked', { name: alt || url });
  label.title = url;
  const button = element(doc, 'button', 'kd-image-allow');
  button.type = 'button';
  button.textContent = features.t('allowRemoteImages');
  button.addEventListener('mousedown', (event) => event.stopPropagation());
  button.addEventListener('click', (event) => {
    event.preventDefault();
    features.allowRemoteImages();
  });
  box.append(label, button);
  return box;
}

function messagePlaceholder(doc: Document, text: string): HTMLElement {
  const box = element(doc, 'span', 'kd-image-placeholder');
  box.textContent = text;
  return box;
}

/** A Markdown image, resolved against the document's folder. */
export function imageView(
  initial: Node,
  view: EditorView,
  _getPos: GetPos,
  features: LiveFeatures,
): NodeView {
  let node = initial;
  const doc = view.dom.ownerDocument;
  const dom = element(doc, 'span', 'kd-image');
  const draw = () => {
    const src = String(node.attrs['src'] ?? '');
    const alt = String(node.attrs['alt'] ?? '');
    const title = String(node.attrs['title'] ?? '');
    const source = resolveImageSource(src, features.documentPath());
    if (source.kind === 'unavailable') {
      const key = source.reason === 'untitled' ? 'imageNeedsSave' : 'imageUnavailable';
      dom.replaceChildren(messagePlaceholder(doc, features.t(key, { name: alt || src })));
      return;
    }
    if (source.kind === 'remote' && !features.remoteImagesAllowed()) {
      dom.replaceChildren(remotePlaceholder(doc, source.url, alt, features));
      return;
    }
    const img = doc.createElement('img');
    img.alt = alt;
    if (title) img.title = title;
    if (source.kind === 'remote') img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      dom.replaceChildren(
        messagePlaceholder(doc, features.t('imageNotFound', { name: alt || src })),
      );
    });
    img.src = source.url;
    dom.replaceChildren(img);
  };
  draw();
  const off = features.onImageSettingsChange(draw);
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      const changed =
        next.attrs['src'] !== node.attrs['src'] || next.attrs['alt'] !== node.attrs['alt'];
      node = next;
      if (changed) draw();
      return true;
    },
    ignoreMutation: () => true,
    destroy: off,
  };
}

/** True if a sanitized fragment shows anything: text or an element with no text, such as an image. */
function showsSomething(fragment: DocumentFragment): boolean {
  if ((fragment.textContent ?? '').trim() !== '') return true;
  return fragment.querySelector('img, hr, br, [' + BLOCKED_REMOTE_ATTR + ']') !== null;
}

/**
 * Raw HTML, shown sanitized. A tag on its own (an opening `<b>` whose
 * closing tag is a separate node) shows nothing when sanitized, so it
 * is shown as its source in a quiet style instead. Selecting the node
 * shows the source too.
 */
export function htmlView(
  initial: Node,
  view: EditorView,
  getPos: GetPos,
  features: LiveFeatures,
): NodeView {
  let node = initial;
  const doc = view.dom.ownerDocument;
  const dom = element(doc, 'span', 'kd-html');
  const draw = () => {
    const value = String(node.attrs['value'] ?? '');
    const fragment = sanitizeHtml(
      value,
      { documentPath: features.documentPath(), remoteAllowed: features.remoteImagesAllowed() },
      doc.defaultView ?? window,
    );
    if (!showsSomething(fragment)) {
      const raw = element(doc, 'code', 'kd-html-source');
      raw.textContent = value;
      dom.replaceChildren(raw);
      return;
    }
    for (const blocked of fragment.querySelectorAll(`img[${BLOCKED_REMOTE_ATTR}]`)) {
      const url = blocked.getAttribute(BLOCKED_REMOTE_ATTR) ?? '';
      blocked.replaceWith(remotePlaceholder(doc, url, blocked.getAttribute('alt') ?? '', features));
    }
    const rendered = element(doc, 'span', 'kd-html-rendered');
    rendered.append(fragment);
    const raw = element(doc, 'code', 'kd-html-source kd-html-selected-source');
    raw.textContent = value;
    dom.replaceChildren(rendered, raw);
  };
  draw();
  const off = features.onImageSettingsChange(draw);
  dom.addEventListener('click', (event) => {
    // Links in rendered HTML must not navigate the app window.
    if ((event.target as Element | null)?.closest?.('a')) event.preventDefault();
    const pos = getPos();
    if (pos === undefined) return;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  });
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      const changed = next.attrs['value'] !== node.attrs['value'];
      node = next;
      if (changed) draw();
      return true;
    },
    ignoreMutation: () => true,
    destroy: off,
  };
}
