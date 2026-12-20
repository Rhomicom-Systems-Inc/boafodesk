/** Scroll containers may hold fractional sizes, so a tab this close to the edge counts as in view. */
const TOLERANCE_PX = 1;

/** Input that can scroll the strip: the wheel, its scrollbar, a tab drag and arrow keys between tabs. */
const USER_INPUTS = ['wheel', 'pointerdown', 'touchmove', 'dragover', 'focusin'] as const;

export interface TabStripFollower {
  /** Scrolls the active tab into view, even if the user had scrolled away from it. */
  reveal(): void;
  dispose(): void;
}

/** How far to scroll along one axis so that the tab fits, or 0 when it is in view. */
function scrollDelta(
  stripStart: number,
  stripSize: number,
  tabStart: number,
  tabSize: number,
): number {
  const before = tabStart - stripStart;
  const after = tabStart + tabSize - (stripStart + stripSize);
  // A tab wider than the strip shows its start.
  if (before < -TOLERANCE_PX || tabSize > stripSize) {
    return Math.abs(before) > TOLERANCE_PX ? before : 0;
  }
  return after > TOLERANCE_PX ? Math.min(after, before) : 0;
}

/**
 * Keeps a tab strip's active tab in view. The dock scrolls to a tab once,
 * when it becomes active. A new tab is still almost empty then, so it grows
 * past the edge afterwards, and nothing scrolls when the strip gets narrower,
 * the session is restored or the tab sits on a hidden row.
 *
 * Scrolling the strip by hand turns this off until the active tab is in view
 * again or another tab becomes active, so the strip is not pulled back.
 */
export function followActiveTab(strip: HTMLElement): TabStripFollower {
  let active: HTMLElement | null = null;
  let following = true;
  /** The user may be moving the strip, so a scroll that hides the active tab is theirs. */
  let userScrolling = false;

  const findActive = (): HTMLElement | null =>
    strip.querySelector<HTMLElement>(':scope > .dv-tab.dv-active-tab');

  const offset = (): { left: number; top: number } => {
    if (!active) return { left: 0, top: 0 };
    const box = strip.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    return {
      left: scrollDelta(box.left + strip.clientLeft, strip.clientWidth, tab.left, tab.width),
      top: scrollDelta(box.top + strip.clientTop, strip.clientHeight, tab.top, tab.height),
    };
  };

  const scroll = (): void => {
    // A hidden strip, such as one behind a maximized group, has no size to scroll in.
    if (!following || strip.clientWidth === 0) return;
    const { left, top } = offset();
    if (left !== 0) strip.scrollLeft += left;
    if (top !== 0) strip.scrollTop += top;
  };

  const sizes = new ResizeObserver(scroll);
  const track = (): void => {
    const found = findActive();
    if (found !== active) {
      if (active) sizes.unobserve(active);
      active = found;
      following = true;
      userScrolling = false;
      if (active) sizes.observe(active);
    }
    scroll();
  };
  const changes = new MutationObserver(track);

  const onUserInput = (event: Event): void => {
    const tab = event.target instanceof Element ? event.target.closest('.dv-tab') : null;
    // A press on a tab selects it, and focusing the active tab does not move the strip away.
    if (event.type === 'pointerdown' && tab) return;
    if (event.type === 'focusin' && tab === active) return;
    userScrolling = true;
  };
  // Input alone proves nothing: a wheel at the end of the strip scrolls nowhere.
  const onScroll = (): void => {
    const { left, top } = offset();
    if (left === 0 && top === 0) following = true;
    else if (userScrolling) following = false;
  };

  // The dock draws its own scrollbar beside the strip, inside the same wrapper.
  const area = strip.closest<HTMLElement>('.dv-scrollable') ?? strip;
  // Captured, because the dock stops some of these events at the strip.
  const listening = { capture: true, passive: true };
  for (const type of USER_INPUTS) area.addEventListener(type, onUserInput, listening);
  strip.addEventListener('scroll', onScroll, { passive: true });
  sizes.observe(strip);
  changes.observe(strip, {
    childList: true,
    subtree: true,
    // A new title on another tab can push the active one out of view.
    characterData: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  track();

  return {
    reveal() {
      following = true;
      userScrolling = false;
      scroll();
    },
    dispose() {
      sizes.disconnect();
      changes.disconnect();
      for (const type of USER_INPUTS) area.removeEventListener(type, onUserInput, listening);
      strip.removeEventListener('scroll', onScroll);
    },
  };
}
