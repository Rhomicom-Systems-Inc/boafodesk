import { z } from 'zod';

/**
 * Themes and window appearance (M4.6). packages/ui owns the design tokens and
 * applies a theme to the page. Main owns the native window materials.
 */

/** The six themes that ship. Ids are stored in settings: never rename one. */
export const THEME_IDS = [
  'classic-dark',
  'classic-light',
  'kente-night',
  'dusk-glass',
  'frost-glass',
  'emerald-glass',
] as const;
export const themeIdSchema = z.enum(THEME_IDS);
export type ThemeId = z.infer<typeof themeIdSchema>;
export const DEFAULT_THEME_ID: ThemeId = 'classic-dark';

/** Setting keys that more than one package reads. */
export const SETTING_KEYS = {
  /** ThemeId. Registered in main, which sets the window materials from it. */
  theme: 'ui.theme',
  /** Boolean. The tab strip wraps onto extra rows when tabs do not fit. */
  tabsWrap: 'workspace.tabs.wrap',
  /** Integer 1 to 10. Most rows a wrapped tab strip may use before it scrolls. */
  tabsMaxRows: 'workspace.tabs.maxRows',
  /** Boolean. Files opened from the file tree share one tab until it is kept open. */
  tabsPreview: 'workspace.tabs.preview',
  /** Integer percent, or null for the theme's own look. See transparencySchema. */
  transparency: 'ui.transparency',
  /**
   * Integer percent, or null for half the background transparency. Applies to
   * tab content: editors, terminals and pages. See transparencySchema.
   */
  surfaceTransparency: 'ui.surfaceTransparency',
} as const;

/** Highest transparency a user can pick, in percent. Text always stays opaque. */
export const MAX_TRANSPARENCY = 80;

/**
 * How see-through the window background is, in percent: 0 is solid, higher
 * shows more of the desktop through the native material. Null keeps each
 * theme's own look (solid, or the designed glass).
 */
export const transparencySchema = z.number().int().min(0).max(MAX_TRANSPARENCY).nullable();

/** How main has set up the sender's window for the current theme. */
export const appearanceStateSchema = z.object({
  themeId: themeIdSchema,
  /**
   * True when the window shows a native translucent material (macOS vibrancy,
   * Windows Mica or Acrylic). False means the page must paint the solid form
   * of a glass theme: on Linux, older Windows, or when the OS asks for
   * reduced transparency or high contrast.
   */
  glass: z.boolean(),
  /** The OS asks for high contrast colors. */
  highContrast: z.boolean(),
  /** The OS asks for less transparency. */
  reducedTransparency: z.boolean(),
  /**
   * The window shows the native material, for a glass theme or for a user
   * transparency. Wider than `glass`, which is about the theme's own form.
   */
  material: z.boolean(),
  /** This system can show a native material at all (macOS, Windows 11). */
  materialAvailable: z.boolean(),
  /** The transparency to paint, or null for the theme's own look. Null whenever `material` is false. */
  transparency: transparencySchema,
  /**
   * The content transparency to paint, or null for half of `transparency`.
   * Null whenever `material` is false.
   */
  surfaceTransparency: transparencySchema,
});
export type AppearanceState = z.infer<typeof appearanceStateSchema>;
