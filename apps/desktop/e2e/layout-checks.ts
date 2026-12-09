import { expect, type Page } from '@playwright/test';

export interface LayoutCheckOptions {
  /** CSS selector of the container to inspect (defaults to `.kd-workbench`). */
  readonly scopeSelector?: string;
  /** Viewport widths to check; height is 800 for widths > 640 and 480 for <= 640. */
  readonly widths?: readonly number[];
}

interface LayoutIssues {
  readonly scopeFound: boolean;
  readonly overlaps: readonly string[];
  readonly overflows: readonly string[];
}

interface FocusState {
  readonly tag: string | null;
  readonly isConnected: boolean;
  readonly isBody: boolean;
}

const DEFAULT_WIDTHS = [1280, 640] as const;

async function settleLayout(page: Page, expectedWidth: number): Promise<void> {
  await page.evaluate(
    (targetWidth) =>
      new Promise<void>((resolve) => {
        let frames = 0;
        let lastScrollWidth = -1;
        const step = () => {
          frames += 1;
          const cw = document.documentElement.clientWidth;
          const sw = document.documentElement.scrollWidth;
          if (frames >= 4 && cw === targetWidth && sw === lastScrollWidth) {
            resolve();
            return;
          }
          lastScrollWidth = sw;
          if (frames >= 20) {
            resolve();
            return;
          }
          setTimeout(() => requestAnimationFrame(step), 16);
        };
        requestAnimationFrame(step);
      }),
    expectedWidth,
  );
}

async function collectLayoutIssues(page: Page, scopeSelector: string): Promise<LayoutIssues> {
  return page.evaluate((rawSelector) => {
    const wantsVisible = rawSelector.endsWith(':visible');
    const selector = wantsVisible ? rawSelector.slice(0, -':visible'.length) : rawSelector;
    const matches = [...document.querySelectorAll<HTMLElement>(selector)];
    const scopeRoot =
      matches.find((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      }) ?? matches[0];
    if (!scopeRoot) {
      return { scopeFound: false, overlaps: [], overflows: [] };
    }

    const OVERLAP_SELECTOR =
      'input, select, textarea, button, [role="button"], label, section, fieldset, [role="region"], [role="group"], [role="form"]';
    const INTERACTIVE_LEAF_SELECTOR = 'input, select, textarea, button, [role="button"], label';
    const IGNORED_THIRD_PARTY =
      '.cm-cursorLayer, .cm-selectionLayer, .cm-gutters, .xterm-helpers, .xterm-screen, .xterm-cursor-layer, .u-over, .u-under, .dv-sash, .dv-resize-container';
    const INTENTIONAL_H_SCROLL =
      '.kd-netscan-scroller, .cm-scroller, .xterm, .xterm-viewport, .xterm-screen, .xterm-helpers, .xterm-scrollable-element, .ProseMirror, pre, table, .dv-tabs-container, .u-wrap, .uplot';
    const PANEL_OVERFLOW_SELECTOR =
      'section, fieldset, form, [role="region"], [role="toolbar"], [role="group"], .kd-panel, .kd-settings, .kd-speed, .kd-netscan, .kd-ssh, .kd-ssh-profile, .kd-transfer, .kd-sftp';

    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const cls =
        typeof el.className === 'string' && el.className.trim() !== ''
          ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '';
      const label = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? '';
      return label ? `${tag}${id}${cls}(${JSON.stringify(label)})` : `${tag}${id}${cls}`;
    };

    const scopeIsFixed = getComputedStyle(scopeRoot).position === 'fixed';

    const hasFixedAncestorInsideScope = (el: Element): boolean => {
      if (scopeIsFixed) return false;
      let cur: Element | null = el;
      while (cur && cur !== scopeRoot) {
        if (getComputedStyle(cur).position === 'fixed') return true;
        cur = cur.parentElement;
      }
      return false;
    };

    interface Box {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    }

    const visibleClippedRect = (el: Element): Box | null => {
      if (el.closest('[hidden], .kd-visually-hidden, [aria-hidden="true"]')) return null;
      const style = getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0
      ) {
        return null;
      }
      const raw = el.getBoundingClientRect();
      if (raw.width <= 0 || raw.height <= 0) return null;

      let left = raw.left;
      let top = raw.top;
      let right = raw.right;
      let bottom = raw.bottom;

      let ancestor = el.parentElement;
      while (ancestor && ancestor !== document.documentElement) {
        const aStyle = getComputedStyle(ancestor);
        const clips =
          aStyle.overflowX !== 'visible' ||
          aStyle.overflowY !== 'visible' ||
          aStyle.overflow !== 'visible';
        if (clips) {
          const ar = ancestor.getBoundingClientRect();
          left = Math.max(left, ar.left);
          top = Math.max(top, ar.top);
          right = Math.min(right, ar.right);
          bottom = Math.min(bottom, ar.bottom);
          if (right - left <= 0 || bottom - top <= 0) return null;
        }
        if (ancestor === scopeRoot) break;
        ancestor = ancestor.parentElement;
      }

      return { left, top, right, bottom };
    };

    const overlaps: string[] = [];
    const seenPairs = new Set<string>();

    const checkPair = (a: Element, b: Element, ra: Box, rb: Box, kind: string): void => {
      if (a === b || a.contains(b) || b.contains(a)) return;
      const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (overlapX > 1 && overlapY > 1) {
        const keyA = describe(a);
        const keyB = describe(b);
        const pairKey = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
        if (seenPairs.has(pairKey)) return;
        seenPairs.add(pairKey);
        overlaps.push(
          `${kind}: ${keyA} [${Math.round(ra.left)},${Math.round(ra.top)}..${Math.round(ra.right)},${Math.round(ra.bottom)}] overlaps ${keyB} [${Math.round(rb.left)},${Math.round(rb.top)}..${Math.round(rb.right)},${Math.round(rb.bottom)}] by ${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px`,
        );
      }
    };

    const candidates = [...scopeRoot.querySelectorAll(OVERLAP_SELECTOR)].filter((el) => {
      if (el.closest(IGNORED_THIRD_PARTY)) return false;
      if (hasFixedAncestorInsideScope(el)) return false;
      return true;
    });

    const rectMap = new Map<Element, Box>();
    for (const el of candidates) {
      const rect = visibleClippedRect(el);
      if (rect) rectMap.set(el, rect);
    }

    // 1) Sibling form controls, labels, buttons, and section containers.
    const byParent = new Map<Element, Element[]>();
    for (const el of rectMap.keys()) {
      const parent = el.parentElement;
      if (!parent) continue;
      let list = byParent.get(parent);
      if (!list) {
        list = [];
        byParent.set(parent, list);
      }
      list.push(el);
    }
    for (const siblings of byParent.values()) {
      for (let i = 0; i < siblings.length; i += 1) {
        const a = siblings[i]!;
        const ra = rectMap.get(a)!;
        for (let j = i + 1; j < siblings.length; j += 1) {
          const b = siblings[j]!;
          const rb = rectMap.get(b)!;
          checkPair(a, b, ra, rb, 'sibling');
        }
      }
    }

    // 2) Non-ancestor interactive leaf controls and labels inside the scope.
    const leaves = [...rectMap.keys()].filter((el) => el.matches(INTERACTIVE_LEAF_SELECTOR));
    for (let i = 0; i < leaves.length; i += 1) {
      const a = leaves[i]!;
      const ra = rectMap.get(a)!;
      for (let j = i + 1; j < leaves.length; j += 1) {
        const b = leaves[j]!;
        const rb = rectMap.get(b)!;
        checkPair(a, b, ra, rb, 'control');
      }
    }

    // 3) Horizontal overflow on root, workbench, and panels inside scopeRoot.
    const overflows: string[] = [];
    const checkOverflow = (el: Element, label: string): void => {
      if (el.closest('[hidden], .kd-visually-hidden, [aria-hidden="true"]')) return;
      if (el !== document.documentElement && el.closest(INTENTIONAL_H_SCROLL)) return;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      if (el.clientWidth <= 0 || el.clientHeight <= 0) return;
      if (el.scrollWidth > el.clientWidth + 1) {
        overflows.push(`${label}: scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`);
      }
    };

    checkOverflow(document.documentElement, 'documentElement');
    const workbench = document.querySelector('.kd-workbench');
    if (workbench) checkOverflow(workbench, '.kd-workbench');
    // `[data-tab-kind="terminal"]` wraps `.xterm` directly with `overflow: hidden`;
    // xterm's hidden `.xterm-helper-textarea` can sit outside the clipped box.
    const isTerminalHost = scopeRoot.matches('[data-tab-kind="terminal"]');
    if (!isTerminalHost) {
      checkOverflow(scopeRoot, `scope(${selector})`);
    }
    for (const panel of scopeRoot.querySelectorAll(PANEL_OVERFLOW_SELECTOR)) {
      if (hasFixedAncestorInsideScope(panel)) continue;
      checkOverflow(panel, describe(panel));
    }

    return { scopeFound: true, overlaps, overflows };
  }, scopeSelector);
}

/**
 * Verifies zero bounding-box overlap among sibling/leaf controls and sections,
 * and zero unintended horizontal overflow across viewport widths (defaulting to
 * 1280x800 and 640x480), restoring 1280x800 afterwards.
 */
export async function assertLayoutIntegrity(
  page: Page,
  options: LayoutCheckOptions = {},
): Promise<void> {
  const scopeSelector = options.scopeSelector ?? '.kd-workbench';
  const widths = options.widths ?? DEFAULT_WIDTHS;

  try {
    for (const width of widths) {
      const height = width <= 640 ? 480 : 800;
      await page.setViewportSize({ width, height });
      await settleLayout(page, width);

      const issues = await collectLayoutIssues(page, scopeSelector);
      expect(issues.scopeFound, `Scope "${scopeSelector}" must exist at ${width}x${height}`).toBe(
        true,
      );
      expect(
        issues.overlaps,
        `Overlapping elements in "${scopeSelector}" at ${width}x${height}`,
      ).toEqual([]);
      expect(
        issues.overflows,
        `Horizontal overflow in "${scopeSelector}" at ${width}x${height}`,
      ).toEqual([]);
    }
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    await settleLayout(page, 1280);
  }
}

/**
 * Verifies every visible modal matching `dialogSelector` keeps its action
 * buttons within the viewport, traps Tab / Shift+Tab focus inside the modal,
 * and dismisses on Escape while restoring focus to a connected non-body element.
 */
export async function assertModalIntegrity(
  page: Page,
  dialogSelector = '[aria-modal="true"]',
): Promise<void> {
  const visibleModals = page.locator(`${dialogSelector}:visible`);
  const modalCount = await visibleModals.count();
  expect(modalCount, `Expected a visible modal matching ${dialogSelector}`).toBeGreaterThan(0);

  // Check action buttons inside every visible modal are reachable within the viewport.
  const clippedButtons = await page.evaluate((selector) => {
    const modals = [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    });
    const issues: string[] = [];
    for (const modal of modals) {
      for (const btn of modal.querySelectorAll<HTMLButtonElement>('button')) {
        const bs = getComputedStyle(btn);
        if (bs.display === 'none' || bs.visibility === 'hidden' || btn.closest('[hidden]')) {
          continue;
        }
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          issues.push(`Button "${btn.textContent?.trim() ?? ''}" has zero size`);
          continue;
        }
        if (
          rect.top < -1 ||
          rect.left < -1 ||
          rect.bottom > window.innerHeight + 1 ||
          rect.right > window.innerWidth + 1
        ) {
          issues.push(
            `Button "${btn.textContent?.trim() ?? ''}" outside viewport ${window.innerWidth}x${window.innerHeight}: [${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.right)},${Math.round(rect.bottom)}]`,
          );
        }
      }
    }
    return issues;
  }, dialogSelector);
  expect(clippedButtons, 'Modal action buttons must stay within viewport').toEqual([]);

  const modal = visibleModals.last();
  const focusableCount = await modal.evaluate((el) => {
    const selector =
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
    return [...el.querySelectorAll<HTMLElement>(selector)].filter((node) => {
      const style = getComputedStyle(node);
      return (
        !node.hasAttribute('disabled') &&
        !node.closest('[hidden]') &&
        style.display !== 'none' &&
        style.visibility !== 'hidden'
      );
    }).length;
  });

  // Ensure initial focus is inside the modal (or focus the modal if needed), then verify Tab / Shift+Tab trap.
  const initiallyInside = await modal.evaluate(
    (el) => document.activeElement !== null && el.contains(document.activeElement),
  );
  expect(initiallyInside, 'Initial focus must be inside the modal').toBe(true);

  const steps = Math.min(10, Math.max(3, focusableCount + 2));
  for (let i = 0; i < steps; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await modal.evaluate(
      (el) => document.activeElement !== null && el.contains(document.activeElement),
    );
    expect(inside, `Tab step ${i + 1} escaped modal`).toBe(true);
  }
  for (let i = 0; i < steps; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const inside = await modal.evaluate(
      (el) => document.activeElement !== null && el.contains(document.activeElement),
    );
    expect(inside, `Shift+Tab step ${i + 1} escaped modal`).toBe(true);
  }

  // Escape dismisses the modal and restores focus to a connected non-body element.
  await page.keyboard.press('Escape');
  await expect(visibleModals).toHaveCount(0);

  const afterEscape: FocusState = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? null,
      isConnected: active?.isConnected ?? false,
      isBody: active === document.body || active === document.documentElement,
    };
  });
  expect(afterEscape.isConnected, 'Focus after Escape must be connected').toBe(true);
  expect(afterEscape.isBody, `Focus after Escape fell back to ${afterEscape.tag}`).toBe(false);
}
