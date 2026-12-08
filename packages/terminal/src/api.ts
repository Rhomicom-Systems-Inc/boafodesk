import type { BoafodeskApi } from '@boafodesk/contracts';

/** The IPC bridge the preload script puts on the window. */
export function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}
