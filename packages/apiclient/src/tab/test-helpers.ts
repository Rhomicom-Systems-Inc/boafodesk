import {
  unavailableWorkbenchServices,
  type ApiResponseSummary,
  type TabContext,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import type { BodyViewFactory } from './response-view';
import { tabTranslate } from './fake-api';

export interface BodyViewCall {
  text: string;
  fileName: string | null;
  destroyed: boolean;
}

/** A body view factory that records what it was asked to show. */
export function recordingBodyViews(): { factory: BodyViewFactory; calls: BodyViewCall[] } {
  const calls: BodyViewCall[] = [];
  const factory: BodyViewFactory = (_parent, options) => {
    const call: BodyViewCall = { text: options.text, fileName: options.fileName, destroyed: false };
    calls.push(call);
    return {
      setText: (text, fileName) => {
        call.text = text;
        call.fileName = fileName;
      },
      destroy: () => {
        call.destroyed = true;
      },
    };
  };
  return { factory, calls };
}

export function makeContext(overrides: Partial<WorkbenchServices> = {}) {
  const titles: string[] = [];
  const stateChanges: number[] = [];
  const context: TabContext = {
    tabId: 'tab1',
    setTitle: (title) => void titles.push(title),
    setDirty: () => undefined,
    symbolsChanged: () => undefined,
    stateChanged: () => void stateChanges.push(1),
    services: unavailableWorkbenchServices(overrides),
    t: tabTranslate,
  };
  return { context, titles, stateChanges };
}

export function response(overrides: Partial<ApiResponseSummary> = {}): ApiResponseSummary {
  return {
    status: 200,
    statusText: 'OK',
    headers: [{ name: 'content-type', value: 'application/json' }],
    finalUrl: 'https://api.example.com/pets',
    redirects: [],
    contentType: 'application/json',
    decodedBytes: 12,
    contentLength: 12,
    timeMs: 42.4,
    body: { kind: 'text', text: '{"a":1,"b":[1,2]}' },
    ...overrides,
  };
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((node) => node.textContent === text);
  if (!found) throw new Error(`No button "${text}"`);
  return found;
}

export function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
