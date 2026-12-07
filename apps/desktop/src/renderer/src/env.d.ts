import type { KentedeskApi } from '@kentedesk/contracts';

declare global {
  interface Window {
    readonly kentedesk: KentedeskApi;
  }
}

export {};
