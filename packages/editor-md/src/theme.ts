import type { KentedeskApi, WorkbenchServices } from '@kentedesk/contracts';
import { themeSetting } from './settings';
import { scopeThemeCss, sanitizeThemeCss } from './theme-css';

const STYLE_ID = 'kd-markdown-user-theme';

interface ThemeHost {
  users: number;
  stop: () => void;
}

const hosts = new WeakMap<Document, ThemeHost>();

/** Reads a setting, falling back to its default when settings are not available (tests, spike). */
export function readSetting<T>(services: WorkbenchServices, key: string, fallback: T): T {
  try {
    return services.settings.get<T>(key) ?? fallback;
  } catch {
    return fallback;
  }
}

async function applyTheme(
  doc: Document,
  id: string,
  api: KentedeskApi,
  report: (message: string) => void,
  isCurrent: () => boolean,
): Promise<void> {
  if (id === '') {
    doc.getElementById(STYLE_ID)?.remove();
    return;
  }
  try {
    const { css } = await api.invoke('theme:read', { id });
    // A newer choice, or the last Markdown tab closing, wins over this late answer.
    if (!isCurrent()) return;
    let style = doc.getElementById(STYLE_ID);
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      doc.head.append(style);
    }
    style.textContent = scopeThemeCss(sanitizeThemeCss(css));
  } catch (error) {
    if (!isCurrent()) return;
    doc.getElementById(STYLE_ID)?.remove();
    report(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Keeps the chosen user theme in the page while at least one Markdown
 * tab is open. User CSS is cleaned (no imports, no remote URLs) and
 * scoped to the Markdown tab, so it cannot restyle the rest of the app.
 * Returns the release function.
 */
export function useMarkdownTheme(
  doc: Document,
  services: WorkbenchServices,
  api: KentedeskApi,
  report: (message: string) => void,
): () => void {
  let host = hosts.get(doc);
  if (!host) {
    let generation = 0;
    let stopped = false;
    const apply = (value: unknown) => {
      const mine = ++generation;
      void applyTheme(
        doc,
        typeof value === 'string' ? value : '',
        api,
        report,
        () => !stopped && mine === generation,
      );
    };
    apply(readSetting(services, themeSetting.key, ''));
    const off = services.settings.onChange(themeSetting.key, apply);
    const created: ThemeHost = {
      users: 0,
      stop: () => {
        stopped = true;
        off();
        doc.getElementById(STYLE_ID)?.remove();
      },
    };
    hosts.set(doc, created);
    host = created;
  }
  const current = host;
  current.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.users--;
    if (current.users === 0) {
      current.stop();
      hosts.delete(doc);
    }
  };
}
