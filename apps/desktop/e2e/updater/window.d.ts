import type { KentedeskApi } from '@kentedesk/contracts';

// Page scripts in these tests run in the renderer, where the preload exposes this API.
declare global {
  interface Window {
    readonly kentedesk: KentedeskApi;
  }
}

export {};
