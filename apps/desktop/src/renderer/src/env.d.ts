import type { BoafodeskApi } from '@boafodesk/contracts';

declare global {
  interface Window {
    readonly boafodesk: BoafodeskApi;
  }
}

export {};
