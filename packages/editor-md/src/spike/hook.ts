import { unavailableWorkbenchServices, type TabInstance } from '@boafodesk/contracts';
import { type Node, Schema } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { MemoryApi } from '../memory-api';
import {
  createMarkdownTabKind,
  editorClosed,
  getLiveEditor,
  type MarkdownTabState,
} from '../tab-kind';

/*
 * Test-only hook for the M0 editor spike. It is installed only when the
 * renderer page is opened with the `#spike-milkdown` hash, so the app never
 * exposes it in normal use. The spike's Playwright script uses it to show
 * the Markdown tab kind full-window and read the Markdown back.
 */

export const SPIKE_HASH = '#spike-milkdown';

export type CursorTarget = 'heading' | 'paragraph' | 'table' | 'list' | 'code' | 'end';

export interface LatencySample {
  /** From the keydown event's time stamp to the next animation frame after the DOM changed. */
  frame: number;
  /** The same, to the first task after that frame, which runs after it was drawn. */
  painted: number;
}

export interface SpikeHook {
  mount(markdown: string): Promise<void>;
  getMarkdown(): string;
  /** Puts the cursor in a block of the given kind, `fraction` of the way through the document. */
  placeCursor(target: CursorTarget, fraction: number, where: 'start' | 'middle' | 'end'): string;
  startLatencyProbe(): void;
  stopLatencyProbe(): LatencySample[];
  /**
   * A control for the IME check: a bare ProseMirror view with only
   * paragraphs, no Milkdown. The cursor goes to `offset` in the paragraph.
   */
  mountControl(paragraph: string, offset: number): void;
  getControlText(): string;
  unmount(): void;
}

const controlSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
    text: {},
  },
});

declare global {
  interface Window {
    boafodeskSpike?: SpikeHook;
  }
}

const STYLE = `
.boafodesk-spike-host { position: fixed; inset: 0; z-index: 1000; background: #fff; color: #111; }
.boafodesk-spike-host .ProseMirror { white-space: pre-wrap; word-wrap: break-word; outline: none; padding: 16px; font: 15px/1.5 system-ui, sans-serif; }
.boafodesk-spike-host pre { background: #f4f4f4; padding: 8px; }
.boafodesk-spike-host table { border-collapse: collapse; }
.boafodesk-spike-host td, .boafodesk-spike-host th { border: 1px solid #ccc; padding: 2px 6px; }
`;

function matches(target: CursorTarget, node: Node, parent: Node | null, isLast: boolean): boolean {
  const parentName = parent?.type.name ?? '';
  switch (target) {
    case 'heading':
      return node.type.name === 'heading';
    case 'paragraph':
      return node.type.name === 'paragraph' && parentName === 'doc' && node.textContent.length > 20;
    case 'table':
      return parentName === 'table_cell';
    case 'list':
      return parentName === 'list_item';
    case 'code':
      return node.type.name === 'code_block';
    case 'end':
      return isLast;
  }
}

export function installSpikeHook(win: Window): void {
  if (win.location.hash !== SPIKE_HASH) return;
  const doc = win.document;
  // Buffers live in memory here: the spike runs the tab without files.
  const api = new MemoryApi();
  const markdownTabKind = createMarkdownTabKind({ api: () => api });
  let host: HTMLElement | undefined;
  let instance: TabInstance<MarkdownTabState> | undefined;
  let bufferId = '';
  let probe: { samples: LatencySample[]; stop: () => void } | undefined;

  let control: EditorView | undefined;

  const unmount = () => {
    control?.destroy();
    control = undefined;
    instance?.dispose();
    instance = undefined;
    host?.remove();
    host = undefined;
  };

  win.boafodeskSpike = {
    async mount(markdown) {
      const previous = bufferId;
      unmount();
      // A new editor starts only once the last one is fully destroyed.
      if (previous) await editorClosed(previous);
      if (!doc.getElementById('boafodesk-spike-style')) {
        const style = doc.createElement('style');
        style.id = 'boafodesk-spike-style';
        style.textContent = STYLE;
        doc.head.append(style);
      }
      host = doc.createElement('div');
      host.className = 'boafodesk-spike-host';
      doc.body.append(host);
      const state = markdownTabKind.create();
      bufferId = state.bufferId;
      api.buffers.set(bufferId, { text: markdown, dirty: false });
      instance = markdownTabKind.render(host, state, {
        tabId: 'spike',
        setTitle: () => undefined,
        setDirty: () => undefined,
        symbolsChanged: () => undefined,
        stateChanged: () => undefined,
        services: unavailableWorkbenchServices(),
        t: (key) => key,
      });
      const started = performance.now();
      while (!getLiveEditor(bufferId)) {
        if (performance.now() - started > 10000) throw new Error('Editor did not start');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    getMarkdown() {
      const editor = getLiveEditor(bufferId);
      if (!editor) throw new Error('No editor is mounted');
      return editor.getMarkdown();
    },
    placeCursor(target, fraction, where) {
      const editor = getLiveEditor(bufferId);
      if (!editor) throw new Error('No editor is mounted');
      const { view } = editor;
      const { doc } = view.state;
      const textblocks: Array<{ node: Node; pos: number; parent: Node | null }> = [];
      doc.descendants((node, pos, parent) => {
        if (node.isTextblock) textblocks.push({ node, pos, parent });
        return !node.isTextblock;
      });
      const found = textblocks.filter((block, index) =>
        matches(target, block.node, block.parent, index === textblocks.length - 1),
      );
      const block = found[Math.min(found.length - 1, Math.floor(found.length * fraction))];
      if (!block) throw new Error(`No block for cursor target ${target}`);
      const size = block.node.content.size;
      const offset = where === 'start' ? 0 : where === 'end' ? size : Math.floor(size / 2);
      const selection = TextSelection.near(doc.resolve(block.pos + 1 + offset));
      view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
      view.focus();
      return `${block.node.type.name} in ${block.parent?.type.name ?? 'doc'} at ${selection.from}`;
    },
    startLatencyProbe() {
      const editor = getLiveEditor(bufferId);
      if (!editor) throw new Error('No editor is mounted');
      probe?.stop();
      const samples: LatencySample[] = [];
      let pending: number | undefined;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key.length === 1) pending = event.timeStamp;
      };
      const observer = new MutationObserver(() => {
        if (pending === undefined) return;
        const start = pending;
        pending = undefined;
        win.requestAnimationFrame(() => {
          const frame = performance.now() - start;
          const channel = new MessageChannel();
          channel.port1.onmessage = () => {
            samples.push({ frame, painted: performance.now() - start });
            channel.port1.close();
          };
          channel.port2.postMessage(null);
        });
      });
      observer.observe(editor.view.dom, { childList: true, subtree: true, characterData: true });
      win.addEventListener('keydown', onKeyDown, true);
      probe = {
        samples,
        stop: () => {
          observer.disconnect();
          win.removeEventListener('keydown', onKeyDown, true);
        },
      };
    },
    stopLatencyProbe() {
      if (!probe) return [];
      probe.stop();
      const { samples } = probe;
      probe = undefined;
      return samples;
    },
    mountControl(paragraph, offset) {
      unmount();
      host = doc.createElement('div');
      host.className = 'boafodesk-spike-host';
      doc.body.append(host);
      const docNode = controlSchema.node('paragraph', null, controlSchema.text(paragraph));
      const state = EditorState.create({ doc: controlSchema.node('doc', null, docNode) });
      control = new EditorView(host, { state });
      control.dispatch(
        control.state.tr.setSelection(TextSelection.create(control.state.doc, 1 + offset)),
      );
      control.focus();
    },
    getControlText() {
      if (!control) throw new Error('No control editor is mounted');
      return control.state.doc.textContent;
    },
    unmount,
  };
}
