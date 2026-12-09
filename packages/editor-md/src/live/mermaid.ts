import type { Mermaid, MermaidConfig } from 'mermaid';

let loader: Promise<Mermaid> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

/**
 * The live view's settings. Diagram directives (`%%{init: ...}%%`) come
 * from untrusted files, so they may not change the keys in `secure`:
 * custom CSS and fonts could load remote URLs, and HTML labels would put
 * HTML inside the SVG.
 */
const CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'dark',
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  secure: [
    'secure',
    'securityLevel',
    'startOnLoad',
    'maxTextSize',
    'suppressErrorRendering',
    'maxEdges',
    'themeCSS',
    'themeVariables',
    'fontFamily',
    'altFontFamily',
    'htmlLabels',
    'flowchart',
    'dompurifyConfig',
  ],
};

/** Loads Mermaid on first use, so it does not slow down startup. */
function loadMermaid(): Promise<Mermaid> {
  loader ??= import('mermaid').then(({ default: mermaid }) => mermaid);
  return loader;
}

/**
 * Runs `task` while no other diagram is being drawn. Mermaid keeps global
 * state (its settings and scratch elements) while it draws, so every user
 * of the shared instance must go through this queue. A task that changes
 * the settings does not affect the live view, which sets its own before
 * each render.
 */
export function runMermaidExclusive<T>(task: (mermaid: Mermaid) => Promise<T>): Promise<T> {
  const run = queue.then(async () => task(await loadMermaid()));
  queue = run.catch(() => undefined);
  return run;
}

export type MermaidResult = { svg: string } | { error: string };

const cache = new Map<string, MermaidResult>();
const CACHE_LIMIT = 100;

/**
 * Renders a diagram to SVG text for the live view. Errors come back as a
 * message, never as a rejection. The SVG is not yet safe to insert: pass
 * it through sanitizeSvg first.
 */
export function renderMermaid(source: string, doc: Document = document): Promise<MermaidResult> {
  // Diagrams follow the app theme's light or dark scheme.
  const inlineScheme = doc.documentElement.style.colorScheme;
  const scheme =
    inlineScheme || (doc.defaultView?.getComputedStyle(doc.documentElement).colorScheme ?? '');
  const theme = scheme === 'light' ? 'default' : 'dark';
  const key = `${theme}\n${source}`;
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  return runMermaidExclusive(async (mermaid): Promise<MermaidResult> => {
    const id = `kd-mermaid-${++counter}`;
    try {
      mermaid.initialize({ ...CONFIG, theme });
      const { svg } = await mermaid.render(id, source);
      return { svg };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    } finally {
      // A failed render can leave its scratch element in the page.
      doc.getElementById(id)?.remove();
      doc.getElementById(`d${id}`)?.remove();
    }
  })
    .catch((error: unknown): MermaidResult => ({
      // Mermaid itself could not be loaded.
      error: error instanceof Error ? error.message : String(error),
    }))
    .then((result) => {
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
      cache.set(key, result);
      return result;
    });
}
