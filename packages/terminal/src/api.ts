import type { KentedeskApi } from '@kentedesk/contracts';

/** The IPC bridge the preload script puts on the window. */
export function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}
