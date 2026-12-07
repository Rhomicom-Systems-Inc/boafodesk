import type { Mermaid } from 'mermaid';

let loader: Promise<Mermaid> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

/** Loads Mermaid on first use, so it does not slow down startup. */
function loadMermaid(): Promise<Mermaid> {
  loader ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
    return mermaid;
  });
  return loader;
}

export type MermaidResult = { svg: string } | { error: string };

const cache = new Map<string, MermaidResult>();
const CACHE_LIMIT = 100;

/**
 * Renders a diagram to SVG text. Renders run one at a time because
 * Mermaid keeps global state while it draws. Errors come back as a
 * message, never as a rejection.
 */
export function renderMermaid(source: string, doc: Document = document): Promise<MermaidResult> {
  const cached = cache.get(source);
  if (cached) return Promise.resolve(cached);
  const run = queue.then(async (): Promise<MermaidResult> => {
    const id = `kd-mermaid-${++counter}`;
    try {
      const mermaid = await loadMermaid();
      const { svg } = await mermaid.render(id, source);
      return { svg };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    } finally {
      // A failed render can leave its scratch element in the page.
      doc.getElementById(id)?.remove();
      doc.getElementById(`d${id}`)?.remove();
    }
  });
  queue = run;
  return run.then((result) => {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
    cache.set(source, result);
    return result;
  });
}
