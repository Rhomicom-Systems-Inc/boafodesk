import type { TabInstance, TabKind } from '@kentedesk/contracts';
import { z } from 'zod';
import { createMarkdownEditor, type MarkdownEditor } from './editor';

export const markdownTabStateSchema = z.object({
  path: z.string().optional(),
  bufferId: z.string(),
  scrollTop: z.number().optional(),
});

export type MarkdownTabState = z.infer<typeof markdownTabStateSchema>;

/**
 * Buffer text by buffer id. M0 has no buffer service yet, so a tab reads its
 * starting text from here. M1 replaces this with buffers owned by main.
 */
const buffers = new Map<string, string>();

export function setBufferText(bufferId: string, text: string): void {
  buffers.set(bufferId, text);
}

/** Live editors by buffer id, so tests and measurements can reach them. */
const liveEditors = new Map<string, MarkdownEditor>();

export function getLiveEditor(bufferId: string): MarkdownEditor | undefined {
  return liveEditors.get(bufferId);
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** The Markdown tab kind. Minimal for M0: M1 builds the full editor. */
export const markdownTabKind: TabKind<MarkdownTabState> = {
  id: 'markdown',
  titleKey: 'editor-md:untitled',
  stateSchema: markdownTabStateSchema,

  create(init) {
    return markdownTabStateSchema.parse({
      ...init,
      bufferId: init?.bufferId ?? crypto.randomUUID(),
    });
  },

  restore(saved) {
    return markdownTabStateSchema.parse(saved);
  },

  render(host, state, context): TabInstance<MarkdownTabState> {
    const element = host.ownerDocument.createElement('div');
    element.className = 'kentedesk-markdown';
    element.style.height = '100%';
    element.style.overflow = 'auto';
    host.append(element);
    context.setTitle(state.path ? baseName(state.path) : context.t('untitled'));

    let editor: MarkdownEditor | undefined;
    let disposed = false;
    const ready = createMarkdownEditor(element, buffers.get(state.bufferId) ?? '', {
      onChange: () => context.setDirty(true),
    }).then(
      (created) => {
        if (disposed) {
          return created.destroy();
        }
        editor = created;
        liveEditors.set(state.bufferId, created);
        if (state.scrollTop) element.scrollTop = state.scrollTop;
        return undefined;
      },
      (error: unknown) => {
        element.textContent = context.t('loadFailed', {
          message: error instanceof Error ? error.message : String(error),
        });
        element.setAttribute('role', 'alert');
      },
    );

    return {
      serialize: () => ({ ...state, scrollTop: element.scrollTop }),
      dispose: () => {
        disposed = true;
        liveEditors.delete(state.bufferId);
        const current = editor;
        editor = undefined;
        ready
          .then(() => current?.destroy())
          .catch((error: unknown) => console.error('Markdown editor failed to close', error))
          .finally(() => element.remove());
      },
      focus: () => editor?.view.focus(),
    };
  },
};
