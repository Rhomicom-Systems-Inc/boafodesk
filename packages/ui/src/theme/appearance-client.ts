import { DEFAULT_THEME_ID, type AppearanceState, type BoafodeskApi } from '@boafodesk/contracts';
import { applyTheme } from './apply';

type Listener = (state: AppearanceState) => void;

let current: AppearanceState | null = null;
const listeners = new Set<Listener>();

function update(state: AppearanceState, doc: Document): void {
  current = state;
  applyTheme(state, doc);
  for (const listener of [...listeners]) {
    try {
      listener(state);
    } catch (error) {
      console.error('[ui] Appearance listener failed:', error);
    }
  }
}

/**
 * Paints the window's theme and keeps it in step with main. `ready` resolves
 * once the first state is painted, so the page can wait for it before its
 * first render. Returns the function that stops listening.
 */
export function connectAppearance(
  api: Pick<BoafodeskApi, 'invoke' | 'on'>,
  doc: Document = document,
): { readonly ready: Promise<void>; dispose(): void } {
  let changed = false;
  const off = api.on('appearance:changed', (state) => {
    changed = true;
    update(state, doc);
  });
  const ready = api.invoke('appearance:get').then(
    (state) => {
      // An event that arrived while the request was out is newer.
      if (!changed) update(state, doc);
    },
    (error: unknown) => {
      console.error('[ui] Cannot read the window appearance:', error);
      // Paint the default theme rather than an unstyled page.
      if (!changed)
        applyTheme({ themeId: DEFAULT_THEME_ID, glass: false, highContrast: false }, doc);
    },
  );
  return { ready, dispose: off };
}

/** The last state main sent for this window, or null before the first one. */
export function getAppearanceState(): AppearanceState | null {
  return current;
}

/** Calls `listener` with each new state from main. Returns the unsubscribe function. */
export function onAppearanceStateChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Forgets the state and listeners. For tests. */
export function resetAppearanceState(): void {
  current = null;
  listeners.clear();
}
