import { z } from 'zod';
import type { KentedeskApi, TabContext, TabInstance, TabKind } from '@kentedesk/contracts';

export const textStateSchema = z.object({ bufferId: z.string().min(1).max(128) });
export type TextState = z.infer<typeof textStateSchema>;

const SAVE_DELAY_MS = 150;

function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

/**
 * A plain text tab for the multi-window spike. Its text lives in main
 * (buffer:set, debounced), so the tab can move to another window or survive
 * a reload without losing unsaved edits.
 */
function mountText(
  host: HTMLElement,
  state: TextState,
  context: TabContext,
): TabInstance<TextState> {
  const api = kentedesk();
  const textarea = document.createElement('textarea');
  textarea.className = 'kd-text-tab';
  textarea.spellcheck = false;
  textarea.disabled = true;
  textarea.setAttribute('aria-label', context.t('editorLabel'));
  host.append(textarea);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let disposed = false;

  const reportError = (error: unknown): void => {
    console.error('Text buffer sync failed:', error);
  };

  const flush = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    api
      .invoke('buffer:set', { bufferId: state.bufferId, text: textarea.value, dirty })
      .catch(reportError);
  };

  const onInput = (): void => {
    if (!dirty) {
      dirty = true;
      context.setDirty(true);
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY_MS);
  };
  textarea.addEventListener('input', onInput);

  api
    .invoke('buffer:get', { bufferId: state.bufferId })
    .then((buffer) => {
      if (disposed) return;
      if (buffer) {
        textarea.value = buffer.text;
        dirty = buffer.dirty;
        context.setDirty(buffer.dirty);
      }
      textarea.disabled = false;
    })
    .catch((error: unknown) => {
      reportError(error);
      if (!disposed) textarea.disabled = false;
    });

  return {
    // Flushing here matters for moves: the buffer:set goes out before the
    // tab:transfer request on the same IPC pipe, so the target window reads
    // the latest text.
    serialize: () => {
      flush();
      return { bufferId: state.bufferId };
    },
    dispose: () => {
      if (disposed) return;
      flush();
      disposed = true;
      textarea.removeEventListener('input', onInput);
      textarea.remove();
    },
    // The buffer is no longer needed once the user closes the tab. Pending
    // edits are dropped so a late buffer:set cannot recreate it.
    close: async () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await api.invoke('buffer:delete', { bufferId: state.bufferId });
    },
    focus: () => textarea.focus(),
  };
}

export const textKind: TabKind<TextState> = {
  id: 'text',
  titleKey: 'title',
  stateSchema: textStateSchema,
  create: (init) => textStateSchema.parse({ bufferId: crypto.randomUUID(), ...init }),
  restore: (saved) => textStateSchema.parse(saved),
  render: mountText,
};
