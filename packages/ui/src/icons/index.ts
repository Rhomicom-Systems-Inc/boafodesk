const SVG_NS = 'http://www.w3.org/2000/svg';

/** Original 16x16 stroke icon markup strings for workbench chrome and trees. */
export const ICON_SVG = {
  files: '<path d="M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z"/><path d="M2.5 6.5h11"/>',
  search: '<circle cx="7" cy="7" r="4.25"/><path d="M10.2 10.2 13.5 13.5"/>',
  sessions:
    '<rect x="2.5" y="3" width="11" height="4" rx="1"/><rect x="2.5" y="9" width="11" height="4" rx="1"/><path d="M5 5h.01M5 11h.01"/>',
  sftp: '<path d="M3 5.5h8.5M9 3l2.5 2.5L9 8M13 10.5H4.5M7 8l-2.5 2.5L7 13"/>',
  outline: '<path d="M3 4h10M5.5 8h7.5M5.5 12h7.5M3 8h.01M3 12h.01"/>',
  chevronRight: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  chevronDown: '<path d="M3.5 6 8 10.5 12.5 6"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  moreVertical:
    '<circle cx="8" cy="3.5" r=".75" fill="currentColor"/><circle cx="8" cy="8" r=".75" fill="currentColor"/><circle cx="8" cy="12.5" r=".75" fill="currentColor"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  menu: '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>',
  settings:
    '<circle cx="8" cy="8" r="2.25"/><path d="M8 2.25v1.5M8 12.25v1.5M2.25 8h1.5M12.25 8h1.5M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1"/>',
  terminal: '<path d="M2.5 3.5h11v9h-11z"/><path d="M4.5 6.5 6.5 8 4.5 9.5M8 9.5h3"/>',
  markdown:
    '<path d="M2.5 3.5h11v9h-11z"/><path d="M4.5 10V6l2 2.25L8.5 6v4M11 6v4m-1.25-1.25L11 10l1.25-1.25"/>',
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M8.75 3.5l-1.5 9"/>',
  speed:
    '<path d="M2.75 11.5a6 6 0 1 1 10.5 0"/><path d="M8 9.5 11 6.5"/><circle cx="8" cy="10" r="1"/>',
  netscan:
    '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.75"/><path d="M8 8 11.75 4.25"/>',
  file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  folder: '<path d="M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z"/>',
  folderOpen: '<path d="M2.5 3.5h4l1.5 1.5h5l-.8 2H3.5l-1 5.5z"/><path d="M3.5 7h10l-1 5.5h-10z"/>',
  symlink: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M6.5 10.5 10 7M7.5 7H10v2.5"/>',
  symbolHeading: '<path d="M4 3.5v9M12 3.5v9M4 8h8"/>',
  symbolFunction:
    '<path d="M6 3.5a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2M10 3.5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2M6.5 8h3"/>',
  symbolClass: '<path d="M8 2.5 13 5.5v5L8 13.5 3 10.5v-5z"/><path d="M3 5.5 8 8.5l5-3M8 8.5v5"/>',
  symbolVariable: '<path d="M3.5 5 6 11l2.5-6M10 6.5h2.5M10 9.5h2.5"/>',
  symbolOther: '<circle cx="8" cy="8" r="4"/>',
} as const;

export type IconName = keyof typeof ICON_SVG;

export const ICON_NAMES = Object.keys(ICON_SVG) as readonly IconName[];

export interface CreateIconOptions {
  readonly size?: number;
  readonly className?: string;
  readonly label?: string;
}

/** Creates an inline 16px stroke SVG element without using `innerHTML`. */
export function createIcon(
  name: IconName,
  options: CreateIconOptions = {},
  doc: Document = document,
): SVGSVGElement {
  const size = options.size ?? 16;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (options.className) svg.setAttribute('class', options.className);
  if (options.label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', options.label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }

  const template = doc.createElementNS(SVG_NS, 'g');
  // Parse the static trusted icon shapes via DOMParser so no raw innerHTML runs on svg directly.
  const parser = new (doc.defaultView ?? window).DOMParser();
  const parsed = parser.parseFromString(
    `<svg xmlns="${SVG_NS}">${ICON_SVG[name]}</svg>`,
    'image/svg+xml',
  );
  for (const child of [...parsed.documentElement.children]) {
    template.append(doc.importNode(child, true));
  }
  while (template.firstChild) svg.append(template.firstChild);
  return svg;
}

/** Decorative Weave Tile brand mark matching docs/brand/boafodesk-logo.svg. */
export const BRAND_LOGO_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
  '<defs>',
  '<pattern id="bd-weave" width="20" height="40" patternUnits="userSpaceOnUse" patternTransform="rotate(45 50 50)">',
  '<rect width="10" height="40" fill="#E8A317"/>',
  '<rect x="10" width="10" height="40" fill="#1E7B4A"/>',
  '<rect x="4.5" width="1" height="40" fill="#1A1A1A"/>',
  '<rect x="14.5" width="1" height="40" fill="#F6F1E7" fill-opacity="0.5"/>',
  '<rect y="6" width="10" height="8" fill="#B3261E"/>',
  '<rect y="9.5" width="10" height="1" fill="#1A1A1A"/>',
  '<rect x="10" y="26" width="10" height="8" fill="#B3261E"/>',
  '<rect x="10" y="29.5" width="10" height="1" fill="#1A1A1A"/>',
  '</pattern>',
  '</defs>',
  '<rect width="100" height="100" rx="22.5" fill="url(#bd-weave)"/>',
  '<rect x="0.5" y="0.5" width="99" height="99" rx="22" fill="none" stroke="#000000" stroke-opacity="0.25"/>',
  '<rect x="23.5" y="26" width="56" height="40" rx="6" fill="#000000" fill-opacity="0.3"/>',
  '<rect x="44" y="62" width="12" height="9.5" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="2.5"/>',
  '<rect x="33" y="70.5" width="34" height="6" rx="3" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="2.5"/>',
  '<rect x="22" y="24" width="56" height="40" rx="6" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="2.5"/>',
  '<rect x="27.5" y="29.5" width="45" height="29" rx="2.5" fill="#1A1A1A"/>',
  '<polyline points="34,38 40,44 34,50" fill="none" stroke="#E8A317" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>',
  '<rect x="43" y="47.5" width="11" height="3.2" rx="1.2" fill="#F6F1E7"/>',
  '</svg>',
].join('');

export const BRAND_LOGO_DATA_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(BRAND_LOGO_SVG)}`;
