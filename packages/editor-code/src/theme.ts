import { HighlightStyle } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

// Colors sit on the workbench background (#1e1f22). Text and every syntax
// color below have a contrast ratio of at least 4.5:1 against it.
const FOREGROUND = '#e6e6e6';
const BACKGROUND = '#1e1f22';

export const darkHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: '#e8a76b' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#9fcf8f' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#d9a5e8' },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: '#8a93a3',
    fontStyle: 'italic',
  },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#7cb8ee' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: '#f0d58a' },
  { tag: [t.typeName, t.className, t.namespace], color: '#5fcfc0' },
  { tag: [t.propertyName, t.attributeName], color: '#b9c4d4' },
  { tag: [t.operator, t.punctuation, t.separator], color: '#c4cad4' },
  { tag: [t.tagName, t.angleBracket], color: '#ee8f8f' },
  { tag: [t.meta, t.processingInstruction], color: '#a3adbf' },
  { tag: t.heading, color: '#e8c36b', fontWeight: 'bold' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: '#6fb1f0', textDecoration: 'underline' },
  { tag: t.invalid, color: '#ff7b7b' },
]);

export const editorTheme = EditorView.theme(
  {
    '&': { color: FOREGROUND, backgroundColor: BACKGROUND, height: '100%' },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      lineHeight: '1.5',
    },
    '.cm-content': { caretColor: '#ffffff' },
    '&.cm-focused': { outline: '2px solid #5b9bf0', outlineOffset: '-2px' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#ffffff' },
    '.cm-selectionBackground': { backgroundColor: '#2f4a73' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: '#35609f',
    },
    '.cm-activeLine': { backgroundColor: '#ffffff0d' },
    '.cm-selectionMatch': { backgroundColor: '#4a5a2f' },
    '&.cm-focused .cm-matchingBracket': {
      backgroundColor: '#3d5a80',
      outline: '1px solid #7fb0ea',
    },
    '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: '#6b2f2f' },
    '.cm-gutters': { color: '#8a93a3', backgroundColor: BACKGROUND, borderRight: '1px solid #333' },
    '.cm-activeLineGutter': { backgroundColor: '#ffffff0d', color: FOREGROUND },
    '.cm-foldPlaceholder': {
      backgroundColor: '#2b2d31',
      color: '#c4cad4',
      border: '1px solid #444',
    },
    '.cm-panels': { backgroundColor: '#2b2d31', color: FOREGROUND },
    '.cm-panels-top': { borderBottom: '1px solid #444' },
    '.cm-panels-bottom': { borderTop: '1px solid #444' },
    '.cm-panel input, .cm-panel button, .cm-panel label': { font: 'inherit' },
    '.cm-panel input[type=text], .cm-panel input:not([type])': {
      color: FOREGROUND,
      backgroundColor: BACKGROUND,
      border: '1px solid #555',
      borderRadius: '3px',
      padding: '2px 6px',
    },
    '.cm-panel button': {
      color: FOREGROUND,
      backgroundColor: '#3a3d44',
      border: '1px solid #555',
      borderRadius: '3px',
      padding: '2px 8px',
      cursor: 'pointer',
    },
    '.cm-panel button:hover': { backgroundColor: '#4a4e57' },
    '.cm-panel button:focus-visible, .cm-panel input:focus-visible': {
      outline: '2px solid #5b9bf0',
      outlineOffset: '1px',
    },
    '.cm-searchMatch': { backgroundColor: '#5b4a1f', outline: '1px solid #8a7330' },
    '.cm-searchMatch-selected': { backgroundColor: '#7a5f1f' },
    '.cm-tooltip': { backgroundColor: '#2b2d31', border: '1px solid #444', color: FOREGROUND },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      backgroundColor: '#35609f',
      color: '#ffffff',
    },
    '.kd-code-bar': {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '6px 10px',
      backgroundColor: '#3b3320',
      color: '#f5e6b8',
    },
    '.kd-code-bar-message': { flex: '1' },
  },
  { dark: true },
);
