import { HighlightStyle } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

// Every color is an app theme token, so the editor follows a theme change
// without being rebuilt. The theme tests check the syntax colors reach
// 4.5:1 against the surface they sit on.
const FOREGROUND = 'var(--kd-text)';
const BACKGROUND = 'var(--kd-surface-bg)';
const MUTED = 'var(--kd-text-muted)';
const BORDER = '1px solid var(--kd-border)';
const FOCUS = '2px solid var(--kd-focus-ring)';
const FAINT = 'color-mix(in srgb, var(--kd-text) 6%, transparent)';

export const highlightStyle = HighlightStyle.define([
  {
    tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword],
    color: 'var(--kd-syntax-keyword)',
  },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--kd-syntax-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--kd-syntax-number)' },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: 'var(--kd-syntax-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: 'var(--kd-syntax-function)',
  },
  {
    tag: [t.definition(t.variableName), t.definition(t.propertyName)],
    color: 'var(--kd-syntax-definition)',
  },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--kd-syntax-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--kd-syntax-property)' },
  { tag: [t.operator, t.punctuation, t.separator], color: MUTED },
  { tag: [t.tagName, t.angleBracket], color: 'var(--kd-syntax-tag)' },
  { tag: [t.meta, t.processingInstruction], color: MUTED },
  { tag: t.heading, color: 'var(--kd-syntax-heading)', fontWeight: 'bold' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--kd-link)', textDecoration: 'underline' },
  { tag: t.invalid, color: 'var(--kd-danger)' },
]);

export const editorTheme = EditorView.theme({
  '&': { color: FOREGROUND, backgroundColor: BACKGROUND, height: '100%' },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    lineHeight: '1.5',
  },
  '.cm-content': { caretColor: FOREGROUND },
  '&.cm-focused': { outline: FOCUS, outlineOffset: '-2px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: FOREGROUND },
  '.cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--kd-selection-bg) 55%, transparent)',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--kd-selection-bg)',
  },
  '.cm-activeLine': { backgroundColor: FAINT },
  '.cm-selectionMatch': { backgroundColor: 'var(--kd-mark-bg)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--kd-selection-bg)',
    outline: '1px solid var(--kd-focus-ring)',
  },
  '&.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'transparent',
    outline: '1px solid var(--kd-danger)',
  },
  '.cm-gutters': { color: MUTED, backgroundColor: BACKGROUND, borderRight: BORDER },
  '.cm-activeLineGutter': { backgroundColor: FAINT, color: FOREGROUND },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--kd-button-bg)',
    color: FOREGROUND,
    border: BORDER,
  },
  '.cm-panels': {
    backgroundColor: 'var(--kd-surface-alt-bg)',
    color: FOREGROUND,
    fontSize: '13px',
  },
  '.cm-panels-top': { borderBottom: BORDER },
  '.cm-panels-bottom': { borderTop: BORDER },
  '.cm-panel input, .cm-panel button, .cm-panel label': { font: 'inherit' },
  '.cm-panel input[type=text], .cm-panel input:not([type])': {
    color: FOREGROUND,
    backgroundColor: 'var(--kd-input-bg)',
    border: '1px solid var(--kd-input-border)',
    borderRadius: '3px',
    padding: '2px 6px',
  },
  '.cm-panel button': {
    color: FOREGROUND,
    backgroundColor: 'var(--kd-button-bg)',
    backgroundImage: 'none',
    border: '1px solid var(--kd-button-border)',
    borderRadius: '3px',
    padding: '2px 8px',
    cursor: 'pointer',
  },
  '.cm-panel button:hover:not(:disabled)': { backgroundColor: 'var(--kd-button-hover-bg)' },
  '.cm-panel button:disabled, .cm-panel input:disabled': {
    opacity: '0.5',
    cursor: 'default',
  },
  '.cm-panel button[name=close]': {
    color: FOREGROUND,
    backgroundColor: 'transparent',
    border: 'none',
    padding: '2px 6px',
  },
  '.cm-panel button:focus-visible, .cm-panel input:focus-visible': {
    outline: FOCUS,
    outlineOffset: '1px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--kd-mark-bg)',
    outline: '1px solid var(--kd-warning)',
  },
  '.cm-searchMatch-selected': {
    backgroundColor: 'var(--kd-selection-bg)',
    outline: '2px solid var(--kd-accent)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--kd-menu-bg)',
    border: BORDER,
    borderRadius: 'var(--kd-radius-md)',
    boxShadow: '0 8px 24px var(--kd-shadow)',
    color: FOREGROUND,
    fontSize: '13px',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--kd-accent)',
    color: 'var(--kd-on-accent)',
  },
  '.kd-code-bar': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 12px',
    fontSize: '13px',
    backgroundColor: 'var(--kd-warning-bg)',
    borderBottom: '1px solid var(--kd-warning)',
    color: FOREGROUND,
  },
  '.kd-code-bar-message': { flex: '1', minWidth: '0' },
  '.kd-code-bar button': {
    flexShrink: '0',
    whiteSpace: 'nowrap',
    font: 'inherit',
    color: FOREGROUND,
    backgroundColor: 'var(--kd-button-bg)',
    border: '1px solid var(--kd-button-border)',
    borderRadius: '4px',
    padding: '2px 10px',
    cursor: 'pointer',
  },
  '.kd-code-bar button:hover': { backgroundColor: 'var(--kd-button-hover-bg)' },
  '.kd-code-bar button:focus-visible': { outline: FOCUS, outlineOffset: '-2px' },
  '.kd-code-loading': { padding: '12px', color: MUTED },
});
