/** Color math for the themes: parsing, blending and WCAG contrast. */

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0 to 1. */
  readonly a: number;
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/i;

/**
 * Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba() (comma or space
 * syntax), and `transparent`. Returns null for anything else.
 */
export function parseColor(value: string): Rgba | null {
  const text = value.trim();
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = HEX.exec(text);
  if (hex) {
    let digits = hex[1] ?? '';
    if (digits.length <= 4) digits = [...digits].map((d) => d + d).join('');
    const byte = (i: number): number => parseInt(digits.slice(i, i + 2), 16);
    return { r: byte(0), g: byte(2), b: byte(4), a: digits.length === 8 ? byte(6) / 255 : 1 };
  }
  const rgb = RGB.exec(text);
  if (rgb) {
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] === '%' ? 100 : 1);
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: alpha };
  }
  return null;
}

/** Paints `top` over an opaque `bottom` and returns the opaque result. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, b: number): number => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

/** WCAG relative luminance of an opaque color. */
export function luminance(color: Rgba): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/**
 * WCAG contrast ratio, from 1 to 21. A translucent foreground is painted on
 * the background first, and a translucent background on `base` (black when
 * absent).
 */
export function contrastRatio(foreground: string, background: string, base = '#000000'): number {
  const fg = parseColor(foreground);
  const bg = parseColor(background);
  const under = parseColor(base);
  if (!fg || !bg || !under) throw new Error(`Cannot compare ${foreground} with ${background}`);
  const solidBg = bg.a < 1 ? composite(bg, under) : bg;
  const solidFg = fg.a < 1 ? composite(fg, solidBg) : fg;
  const [light, dark] = [luminance(solidFg), luminance(solidBg)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

/** True for a background that needs dark text. */
export function isLight(color: string): boolean {
  const parsed = parseColor(color);
  return parsed !== null && luminance(parsed) > 0.18;
}

/**
 * `color` with its alpha set to `alpha` (0 to 1), as rgb(). `transparent`
 * and anything that does not parse come back unchanged.
 */
export function withAlpha(color: string, alpha: number): string {
  const parsed = parseColor(color);
  if (!parsed || color.trim() === 'transparent') return color;
  const percent = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 10;
  const channel = (value: number): number => Math.round(value);
  return `rgb(${channel(parsed.r)} ${channel(parsed.g)} ${channel(parsed.b)} / ${percent}%)`;
}
