import type { ThemeId } from '@boafodesk/contracts';
import { getTheme, resolveTokens, surfaceTransparency } from './themes';
import { TOKEN_NAMES, tokenVar, type TokenName } from './tokens';
import './theme.css';
import '../components/primitives.css';

/** What the page needs to paint a theme. AppearanceState carries all of it. */
export interface ThemeRequest {
  readonly themeId: ThemeId;
  /** The window shows a native material, so glass themes stay translucent. */
  readonly glass: boolean;
  readonly highContrast: boolean;
  /** The user's transparency in percent, or null (the default) for the theme's own look. */
  readonly transparency?: number | null;
  /** The user's content transparency in percent, or null (the default) for half of `transparency`. */
  readonly surfaceTransparency?: number | null;
}

export interface AppliedTheme {
  readonly themeId: ThemeId;
  readonly colorScheme: 'light' | 'dark';
  /** True when the page paints translucent chrome over a material. */
  readonly glass: boolean;
  readonly highContrast: boolean;
  readonly transparency: number | null;
  /** How see-through tab content is painted, in percent, or null when it is solid. */
  readonly surfaceTransparency: number | null;
}

type Listener = (theme: AppliedTheme) => void;

let applied: AppliedTheme | null = null;
const listeners = new Set<Listener>();

/**
 * Paints a theme on a document: sets every token as a CSS custom property on
 * the root element, plus --kd-surface-opacity for backgrounds painted outside
 * the tokens (the terminal), then the data-theme, data-glass, data-contrast,
 * data-transparency and data-surface-transparency attributes. Packages that cannot import this module can watch those
 * attributes; they change after the properties, so a reader sees the new
 * values. Listeners run only when something changed.
 */
export function applyTheme(request: ThemeRequest, doc: Document = document): AppliedTheme {
  const theme = getTheme(request.themeId);
  const glass = theme.glass && request.glass && !request.highContrast;
  const transparency = request.highContrast ? null : (request.transparency ?? null);
  const options = {
    glass,
    highContrast: request.highContrast,
    transparency,
    surfaceTransparency: request.surfaceTransparency ?? null,
  };
  const tokens = resolveTokens(theme, options);
  const surface = surfaceTransparency(options);
  const root = doc.documentElement;
  for (const name of TOKEN_NAMES) root.style.setProperty(tokenVar(name), tokens[name]);
  root.style.setProperty('--kd-surface-opacity', `${100 - (surface ?? 0)}%`);
  root.style.colorScheme = theme.colorScheme;
  root.dataset['theme'] = theme.id;
  root.dataset['glass'] = glass ? 'on' : 'off';
  root.dataset['contrast'] = request.highContrast ? 'high' : 'normal';
  root.dataset['transparency'] = transparency === null ? 'theme' : String(transparency);
  root.dataset['surfaceTransparency'] = surface === null ? 'off' : String(surface);

  const next: AppliedTheme = {
    themeId: theme.id,
    colorScheme: theme.colorScheme,
    glass,
    highContrast: request.highContrast,
    transparency,
    surfaceTransparency: surface,
  };
  const changed =
    applied === null ||
    applied.themeId !== next.themeId ||
    applied.glass !== next.glass ||
    applied.highContrast !== next.highContrast ||
    applied.transparency !== next.transparency ||
    applied.surfaceTransparency !== next.surfaceTransparency;
  applied = next;
  if (changed) {
    for (const listener of [...listeners]) {
      try {
        listener(next);
      } catch (error) {
        console.error('[ui] Theme listener failed:', error);
      }
    }
  }
  return next;
}

/** The theme last painted with applyTheme, or null before the first one. */
export function getAppliedTheme(): AppliedTheme | null {
  return applied;
}

/** Calls `listener` after each theme change. Returns the unsubscribe function. */
export function onAppliedThemeChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The current value of a token as a concrete color, for code that cannot use
 * CSS variables (canvas and WebGL drawing). Empty before a theme is applied.
 */
export function readToken(name: TokenName, doc: Document = document): string {
  const root = doc.documentElement;
  const inline = root.style.getPropertyValue(tokenVar(name)).trim();
  if (inline) return inline;
  return doc.defaultView?.getComputedStyle(root).getPropertyValue(tokenVar(name)).trim() ?? '';
}

/** Forgets the applied theme and listeners. For tests. */
export function resetAppliedTheme(): void {
  applied = null;
  listeners.clear();
}
