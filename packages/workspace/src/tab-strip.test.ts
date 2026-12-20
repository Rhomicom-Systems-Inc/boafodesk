// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followActiveTab, type TabStripFollower } from './tab-strip';

const ROW = 32;

let resized: Map<Element, () => void>;
let strip: HTMLDivElement;
let follower: TabStripFollower | null;
/** Size of the strip's visible part, and the width of each tab. Tabs sit side by side, or in rows. */
let view: { width: number; height: number };
let widths: Map<Element, number>;
let perRow: number;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
}

function addTab(width: number): HTMLDivElement {
  const tab = document.createElement('div');
  tab.className = 'dv-tab';
  widths.set(tab, width);
  tab.getBoundingClientRect = () => {
    const tabs = [...strip.children];
    const index = tabs.indexOf(tab);
    const row = Math.floor(index / perRow);
    const before = tabs.slice(row * perRow, index);
    const left = before.reduce((sum, other) => sum + (widths.get(other) ?? 0), 0);
    return rect(100 + left - strip.scrollLeft, row * ROW - strip.scrollTop, widths.get(tab)!, ROW);
  };
  strip.append(tab);
  return tab;
}

function activate(tab: Element): void {
  for (const other of strip.children) other.classList.toggle('dv-active-tab', other === tab);
}

/** Changes a tab's width and reports it, as the browser does after layout. */
function resizeTab(tab: Element, width: number): void {
  widths.set(tab, width);
  resized.get(tab)?.();
}

/** Lets the mutation observer run. */
const settle = () => Promise.resolve();

beforeEach(() => {
  resized = new Map();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element): void {
        resized.set(target, this.callback);
      }
      unobserve(target: Element): void {
        resized.delete(target);
      }
      disconnect(): void {
        resized.clear();
      }
    },
  );
  widths = new Map();
  perRow = Infinity;
  view = { width: 300, height: ROW };
  const area = document.createElement('div');
  area.className = 'dv-scrollable';
  strip = document.createElement('div');
  area.append(strip);
  document.body.append(area);
  Object.defineProperty(strip, 'clientWidth', { get: () => view.width });
  Object.defineProperty(strip, 'clientHeight', { get: () => view.height });
  strip.getBoundingClientRect = () => rect(100, 0, view.width, view.height);
  follower = null;
});

afterEach(() => {
  follower?.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('followActiveTab', () => {
  it('scrolls to a new tab after its header has grown', async () => {
    for (let i = 0; i < 3; i += 1) addTab(100);
    activate(strip.children[0]!);
    follower = followActiveTab(strip);
    expect(strip.scrollLeft).toBe(0);

    const added = addTab(0);
    activate(added);
    await settle();
    resizeTab(added, 100);
    expect(strip.scrollLeft).toBe(100);
  });

  it('scrolls back to a tab left of the view, and leaves a tab in view alone', async () => {
    for (let i = 0; i < 6; i += 1) addTab(100);
    activate(strip.children[5]!);
    follower = followActiveTab(strip);
    expect(strip.scrollLeft).toBe(300);

    activate(strip.children[4]!);
    await settle();
    expect(strip.scrollLeft).toBe(300);
    activate(strip.children[1]!);
    await settle();
    expect(strip.scrollLeft).toBe(100);
  });

  it('keeps the tab in view when the strip gets narrower', () => {
    for (let i = 0; i < 3; i += 1) addTab(100);
    activate(strip.children[2]!);
    follower = followActiveTab(strip);
    view.width = 150;
    resized.get(strip)?.();
    expect(strip.scrollLeft).toBe(150);
  });

  it('scrolls to a hidden row', () => {
    perRow = 2;
    for (let i = 0; i < 6; i += 1) addTab(100);
    activate(strip.children[5]!);
    follower = followActiveTab(strip);
    expect(strip.scrollTop).toBe(2 * ROW);
    expect(strip.scrollLeft).toBe(0);
  });

  it('keeps the tab in view when the title of a tab before it gets longer', async () => {
    const first = addTab(200);
    first.textContent = 'a';
    const last = addTab(400);
    activate(last);
    follower = followActiveTab(strip);
    await settle();
    const before = strip.scrollLeft;
    widths.set(first, (widths.get(first) ?? 0) + 50);
    (first.firstChild as Text).data = 'a longer title';
    await settle();
    expect(strip.scrollLeft).toBe(before + 50);
  });

  it('shows the start of a tab wider than the strip', () => {
    addTab(100);
    activate(addTab(500));
    follower = followActiveTab(strip);
    expect(strip.scrollLeft).toBe(100);
    resized.get(strip)?.();
    expect(strip.scrollLeft).toBe(100);
  });

  it('does not pull the strip back after the user scrolled away', async () => {
    for (let i = 0; i < 6; i += 1) addTab(100);
    activate(strip.children[0]!);
    follower = followActiveTab(strip);
    strip.dispatchEvent(new Event('wheel', { bubbles: true }));
    strip.scrollLeft = 250;
    strip.dispatchEvent(new Event('scroll'));
    resizeTab(strip.children[0]!, 120);
    expect(strip.scrollLeft).toBe(250);

    // Another tab, or an explicit reveal, starts following again.
    activate(strip.children[1]!);
    await settle();
    expect(strip.scrollLeft).toBe(120);
  });

  it('reveals the tab on request, and follows again once the user scrolls it into view', () => {
    for (let i = 0; i < 6; i += 1) addTab(100);
    activate(strip.children[5]!);
    follower = followActiveTab(strip);
    strip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event('scroll'));
    resized.get(strip)?.();
    expect(strip.scrollLeft).toBe(0);
    follower.reveal();
    expect(strip.scrollLeft).toBe(300);

    strip.dispatchEvent(new Event('wheel', { bubbles: true }));
    strip.dispatchEvent(new Event('scroll'));
    resizeTab(strip.children[5]!, 150);
    expect(strip.scrollLeft).toBe(350);
  });

  it('keeps following after a press on a tab', () => {
    for (let i = 0; i < 4; i += 1) addTab(100);
    activate(strip.children[3]!);
    follower = followActiveTab(strip);
    strip.children[3]!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    resizeTab(strip.children[3]!, 150);
    expect(strip.scrollLeft).toBe(150);
  });

  it('keeps following after a wheel that scrolled nothing', () => {
    for (let i = 0; i < 4; i += 1) addTab(100);
    activate(strip.children[3]!);
    follower = followActiveTab(strip);
    strip.dispatchEvent(new Event('wheel', { bubbles: true }));
    view.width = 200;
    resized.get(strip)?.();
    expect(strip.scrollLeft).toBe(200);
  });

  it('leaves the strip alone while the keyboard moves focus to another tab', () => {
    for (let i = 0; i < 6; i += 1) addTab(100);
    activate(strip.children[5]!);
    follower = followActiveTab(strip);
    strip.children[0]!.dispatchEvent(new Event('focusin', { bubbles: true }));
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event('scroll'));
    resized.get(strip)?.();
    expect(strip.scrollLeft).toBe(0);
  });

  it('stops when disposed', async () => {
    for (let i = 0; i < 4; i += 1) addTab(100);
    activate(strip.children[0]!);
    follower = followActiveTab(strip);
    follower.dispose();
    activate(strip.children[3]!);
    await settle();
    expect(strip.scrollLeft).toBe(0);
    expect(resized.size).toBe(0);
  });
});
