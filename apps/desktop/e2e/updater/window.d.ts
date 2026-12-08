import type { BoafodeskApi } from '@boafodesk/contracts';

// Page scripts in these tests run in the renderer, where the preload exposes this API.
declare global {
  interface Window {
    readonly boafodesk: BoafodeskApi;
  }
}

export {};
