import type { MainRegistry } from '@boafodesk/contracts';

/** Minimal Electron clipboard slice so tests can swap in a stub. */
export interface SystemClipboardWriter {
  writeText(text: string): void;
}

/**
 * Registers the write-only clipboard IPC channel for trusted renderer frames.
 * Reading the clipboard stays outside renderer reach (decision record 0038).
 */
export function registerClipboardIpc(
  registry: MainRegistry,
  clipboard: SystemClipboardWriter,
): void {
  registry.handle('clipboard:writeText', (request) => {
    clipboard.writeText(request.text);
  });
}
