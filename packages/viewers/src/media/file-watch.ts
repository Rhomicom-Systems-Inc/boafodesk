import type { BoafodeskApi, EventPayload } from '@boafodesk/contracts';

export function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

/**
 * Calls `listener` when the file at `path` changes or goes away on disk.
 * Returns a function that stops watching.
 */
export function watchFile(
  api: BoafodeskApi,
  path: string,
  listener: (change: EventPayload<'file:changed'>) => void,
): () => void {
  let stopped = false;
  let watching = false;
  const off = api.on('file:changed', (change) => {
    if (change.path === path) listener(change);
  });
  const unwatch = (): void => {
    api
      .invoke('file:unwatch', { path })
      .catch((error: unknown) => console.error('Could not stop watching a file:', error));
  };
  api.invoke('file:watch', { path }).then(
    () => {
      watching = true;
      // Stopped while the request ran: stop() left this watch to be undone here.
      if (stopped) unwatch();
    },
    (error: unknown) => console.error('Could not watch a file:', error),
  );
  return () => {
    if (stopped) return;
    stopped = true;
    off();
    // Main counts watches per path, so each one is undone exactly once.
    if (watching) unwatch();
  };
}
