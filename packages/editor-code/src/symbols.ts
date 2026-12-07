import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import type { DocumentSymbol } from '@kentedesk/contracts';

type SymbolKind = DocumentSymbol['kind'];
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

interface Rule {
  readonly kind: SymbolKind;
  /** Direct child nodes that hold the name, tried in order. */
  readonly nameNodes: readonly string[];
}

// Node names come from the Lezer grammars in @codemirror/language-data. A
// grammar that is missing here simply yields no symbols.
const RULES: Readonly<Record<string, Rule>> = {
  // JavaScript, TypeScript
  FunctionDeclaration: { kind: 'function', nameNodes: ['VariableDefinition', 'Definition'] },
  ClassDeclaration: { kind: 'class', nameNodes: ['VariableDefinition', 'Definition'] },
  MethodDeclaration: { kind: 'function', nameNodes: ['PropertyDefinition', 'Definition'] },
  InterfaceDeclaration: { kind: 'class', nameNodes: ['TypeDefinition', 'Definition'] },
  EnumDeclaration: { kind: 'class', nameNodes: ['TypeDefinition'] },
  TypeAliasDeclaration: { kind: 'other', nameNodes: ['TypeDefinition'] },
  // Python
  FunctionDefinition: { kind: 'function', nameNodes: ['VariableName'] },
  ClassDefinition: { kind: 'class', nameNodes: ['VariableName'] },
  // Go
  FunctionDecl: { kind: 'function', nameNodes: ['DefName'] },
  MethodDecl: { kind: 'function', nameNodes: ['FieldName'] },
  TypeSpec: { kind: 'class', nameNodes: ['DefName'] },
  // Rust
  FunctionItem: { kind: 'function', nameNodes: ['BoundIdentifier'] },
  StructItem: { kind: 'class', nameNodes: ['TypeIdentifier'] },
  EnumItem: { kind: 'class', nameNodes: ['TypeIdentifier'] },
  TraitItem: { kind: 'class', nameNodes: ['TypeIdentifier'] },
};

const MARKDOWN_HEADING = /^(?:ATX|Setext)Heading([1-6])$/;

function nameOf(node: SyntaxNode, names: readonly string[], doc: Text): string | null {
  for (const wanted of names) {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === wanted) return doc.sliceString(child.from, child.to);
    }
  }
  return null;
}

function isTopLevel(node: SyntaxNode): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (parent.name === 'Script' || parent.name === 'Program') return true;
  return parent.name === 'ExportDeclaration' && parent.parent?.name === 'Script';
}

function headingText(node: SyntaxNode, doc: Text): string {
  const raw = doc.sliceString(node.from, node.to).split('\n', 1)[0] ?? '';
  return raw
    .replace(/^\s*#+/, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
}

/** Top-level `const f = () => {}` is a function, any other initializer a variable. */
function variableSymbols(node: SyntaxNode, doc: Text): { name: string; kind: SymbolKind }[] {
  const names: string[] = [];
  let hasFunctionValue = false;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'VariableDefinition') names.push(doc.sliceString(child.from, child.to));
    if (child.name === 'ArrowFunction' || child.name === 'FunctionExpression') {
      hasFunctionValue = true;
    }
  }
  const kind: SymbolKind = hasFunctionValue && names.length === 1 ? 'function' : 'variable';
  return names.map((name) => ({ name, kind }));
}

/**
 * Outline entries from the syntax tree, best effort. Works for the grammars
 * with obvious node names (JavaScript, TypeScript, Python, Go, Rust, Java and
 * Markdown headings). Returns [] when the language is plain text or its
 * grammar is not loaded yet.
 */
export function extractSymbols(state: EditorState): DocumentSymbol[] {
  const doc = state.doc;
  const tree = ensureSyntaxTree(state, doc.length, 100) ?? syntaxTree(state);
  const symbols: DocumentSymbol[] = [];
  const open: { from: number; to: number }[] = [];

  const add = (node: SyntaxNode, name: string, kind: SymbolKind, level: number): void => {
    const line = doc.lineAt(node.from);
    symbols.push({
      name,
      kind,
      level,
      location: { line: line.number, column: node.from - line.from + 1 },
    });
  };

  tree.iterate({
    enter(ref) {
      const heading = MARKDOWN_HEADING.exec(ref.name);
      if (heading) {
        add(ref.node, headingText(ref.node, doc), 'heading', Number(heading[1]));
        return false;
      }
      const node = ref.node;
      if (ref.name === 'VariableDeclaration' && isTopLevel(node)) {
        for (const item of variableSymbols(node, doc)) add(node, item.name, item.kind, 1);
        return;
      }
      if (ref.name === 'AssignStatement' && node.parent?.name === 'Script') {
        const first = node.firstChild;
        if (first?.name === 'VariableName') {
          add(node, doc.sliceString(first.from, first.to), 'variable', 1);
        }
        return;
      }
      const rule = RULES[ref.name];
      if (!rule) return;
      const name = nameOf(node, rule.nameNodes, doc);
      if (name === null) return;
      while (open.length > 0 && open[open.length - 1]!.to <= ref.from) open.pop();
      add(node, name, rule.kind, open.length + 1);
      open.push({ from: ref.from, to: ref.to });
    },
  });
  return symbols;
}
