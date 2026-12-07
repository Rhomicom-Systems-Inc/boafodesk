import katexCss from 'katex/dist/katex.min.css?raw';
import { katexFonts } from './katex-fonts';

/** Keeps the woff2 source of each KaTeX font face, as a data: URL, and drops the rest. */
const FONT_SOURCE =
  /src:url\(fonts\/([^)]+)\.woff2\) format\("woff2"\)(?:,url\([^)]*\) format\("[^"]*"\))*/g;

/** Rewrites KaTeX's stylesheet so each font face loads from its data: URL. */
export function embedKatexFonts(css: string, fonts: Readonly<Record<string, string>>): string {
  return css.replace(FONT_SOURCE, (match, name: string) => {
    const dataUrl = fonts[name];
    return dataUrl ? `src:url(${dataUrl}) format("woff2")` : match;
  });
}

export function embeddedKatexCss(): string {
  return embedKatexFonts(katexCss, katexFonts);
}

/** The built-in print-friendly look of an exported document. */
export const baseCss = `
:root { color-scheme: light; }
html { font-size: 16px; }
body {
  margin: 0;
  background: #fff;
  color: #1c1f23;
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.6;
}
.markdown-body {
  max-width: 46rem;
  margin: 0 auto;
  padding: 2.5rem 1.5rem 4rem;
  overflow-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
  font-family: "Helvetica Neue", Arial, sans-serif;
  line-height: 1.25;
  margin: 1.8em 0 0.6em;
  break-after: avoid;
}
h1 { font-size: 2rem; border-bottom: 1px solid #d0d4d9; padding-bottom: 0.3em; }
h2 { font-size: 1.5rem; border-bottom: 1px solid #e3e6ea; padding-bottom: 0.2em; }
h3 { font-size: 1.25rem; }
h4 { font-size: 1.05rem; }
h5, h6 { font-size: 1rem; color: #4a5059; }
p, ul, ol, blockquote, pre, table, figure { margin: 0 0 1em; }
ul, ol { padding-left: 1.6em; }
li > ul, li > ol { margin-bottom: 0; }
li.task-list-item { list-style: none; margin-left: -1.4em; }
li.task-list-item input { margin-right: 0.45em; }
a { color: #0b5cad; text-decoration: underline; }
blockquote {
  margin-left: 0;
  padding: 0.1em 1em;
  border-left: 4px solid #c3c8ce;
  color: #4a5059;
}
code, pre {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.9em;
}
code { background: #f1f3f5; padding: 0.1em 0.3em; border-radius: 3px; }
pre {
  background: #f6f7f8;
  border: 1px solid #e0e3e7;
  border-radius: 4px;
  padding: 0.8em 1em;
  overflow-x: auto;
  white-space: pre-wrap;
  break-inside: avoid;
}
pre code { background: none; padding: 0; }
table { border-collapse: collapse; max-width: 100%; }
th, td { border: 1px solid #c3c8ce; padding: 0.35em 0.7em; text-align: left; }
th { background: #f1f3f5; }
tr { break-inside: avoid; }
img, svg { max-width: 100%; height: auto; }
hr { border: 0; border-top: 1px solid #d0d4d9; margin: 2em 0; }
.mermaid-diagram { text-align: center; margin: 0 0 1em; break-inside: avoid; }
.katex-display { overflow-x: auto; overflow-y: hidden; }
@media print {
  .markdown-body { max-width: none; padding: 0; }
  a { color: inherit; }
}
`;
