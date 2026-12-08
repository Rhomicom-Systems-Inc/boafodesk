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
  settings:
    '<circle cx="8" cy="8" r="2.25"/><path d="M8 2.25v1.5M8 12.25v1.5M2.25 8h1.5M12.25 8h1.5M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1"/>',
  terminal: '<path d="M2.5 3.5h11v9h-11z"/><path d="M4.5 6.5 6.5 8 4.5 9.5M8 9.5h3"/>',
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
