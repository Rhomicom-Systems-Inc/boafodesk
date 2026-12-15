import { printParseErrorCode, visit, type JSONVisitor } from 'jsonc-parser';
import { TREE_VIEW_MAX_NODES } from '@boafodesk/contracts';
import { decodeBytes } from './decode';
import {
  FLAG_REPEATED_KEY,
  ModelBuilder,
  NodeKind,
  TooManyNodes,
  type NodeKindId,
  type TreeIssue,
  type TreeParseResult,
} from './tree-model';

export interface JsonOptions {
  /** True for `.jsonc`: comments and trailing commas are allowed. */
  readonly allowComments: boolean;
  readonly maxNodes?: number;
}

/** jsonc-parser's error names. Its code enum cannot be imported under verbatimModuleSyntax. */
const MESSAGES: Record<string, string> = {
  InvalidSymbol: 'Invalid symbol.',
  InvalidNumberFormat: 'Invalid number.',
  PropertyNameExpected: 'A property name was expected here.',
  ValueExpected: 'A value was expected here.',
  ColonExpected: 'A colon was expected here.',
  CommaExpected: 'A comma was expected here.',
  CloseBraceExpected: 'A closing brace was expected here.',
  CloseBracketExpected: 'A closing bracket was expected here.',
  EndOfFileExpected: 'The file should end here.',
  InvalidCommentToken: 'Comments are not allowed in this file type.',
  UnexpectedEndOfComment: 'The comment is not closed.',
  UnexpectedEndOfString: 'The string is not closed.',
  UnexpectedEndOfNumber: 'The number is not complete.',
  InvalidUnicode: 'Invalid Unicode escape.',
  InvalidEscapeCharacter: 'Invalid escape character.',
  InvalidCharacter: 'Invalid character in a string.',
};

/** True when the last thing before `offset` that is not white space is a comma. */
function followsComma(text: string, offset: number): boolean {
  for (let i = offset - 1; i >= 0; i -= 1) {
    const char = text[i]!;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') continue;
    return char === ',';
  }
  return false;
}

interface Container {
  readonly id: number;
  /** First member of each key, for objects. */
  readonly keys: Map<string, { id: number; line: number }> | null;
}

interface PendingKey {
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly first: { id: number; line: number } | null;
}

/**
 * Parses JSON, or JSON with comments, into a tree model. `jsonc-parser` gives
 * every value its offset and length, so a number is shown as it is written
 * (12345678901234567890 stays whole) and a key used twice in one object is
 * flagged. Syntax errors are listed and the parser carries on, so the tree
 * shows whatever could be read.
 */
export function parseJson(bytes: Uint8Array, options: JsonOptions): TreeParseResult {
  const { allowComments, maxNodes = TREE_VIEW_MAX_NODES } = options;
  const decoded = decodeBytes(bytes, 'json');
  const text = decoded.text;
  const issues: TreeIssue[] = [];
  if (decoded.lossy) {
    issues.push({
      severity: 'warning',
      message: `Some bytes are not valid ${decoded.encoding} and were replaced.`,
      line: 0,
      column: 0,
    });
  }
  const builder = new ModelBuilder('json', maxNodes);
  const containers: Container[] = [{ id: 0, keys: null }];
  let pending: PendingKey | null = null;
  let lastErrorOffset = -1;

  const top = (): Container => containers[containers.length - 1]!;

  /** Adds a value under the open container, named by the key waiting for it. */
  function addValue(kind: NodeKindId, value: string | null, line: number, column: number): number {
    const container = top();
    const key = pending;
    pending = null;
    if (key === null) {
      return builder.add(container.id, kind, null, value, line + 1, column + 1);
    }
    let flags = 0;
    if (key.first) flags = FLAG_REPEATED_KEY;
    const id = builder.add(container.id, kind, key.name, value, key.line, key.column, flags);
    if (key.first) {
      builder.setFlag(key.first.id, FLAG_REPEATED_KEY);
      issues.push({
        severity: 'warning',
        message: `The key "${key.name}" is used more than once in this object (first on line ${key.first.line}).`,
        line: key.line,
        column: key.column,
      });
    } else {
      container.keys?.set(key.name, { id, line: key.line });
    }
    return id;
  }

  const visitor: JSONVisitor = {
    onObjectBegin: (_offset, _length, line, column) => {
      const id = addValue(NodeKind.Object, null, line, column);
      containers.push({ id, keys: new Map() });
    },
    onObjectProperty: (name, _offset, _length, line, column) => {
      pending = {
        name,
        line: line + 1,
        column: column + 1,
        first: top().keys?.get(name) ?? null,
      };
    },
    onObjectEnd: () => {
      pending = null;
      if (containers.length > 1) containers.pop();
    },
    onArrayBegin: (_offset, _length, line, column) => {
      const id = addValue(NodeKind.Array, null, line, column);
      containers.push({ id, keys: null });
    },
    onArrayEnd: () => {
      pending = null;
      if (containers.length > 1) containers.pop();
    },
    onLiteralValue: (value, offset, length, line, column) => {
      if (typeof value === 'string') addValue(NodeKind.String, value, line, column);
      else if (typeof value === 'number') {
        addValue(NodeKind.Number, text.slice(offset, offset + length), line, column);
      } else if (typeof value === 'boolean') {
        addValue(NodeKind.Boolean, String(value), line, column);
      } else addValue(NodeKind.Null, 'null', line, column);
    },
    onError: (code, offset, _length, line, column) => {
      // One mistake can report twice at the same place.
      if (offset === lastErrorOffset) return;
      lastErrorOffset = offset;
      const codeName = printParseErrorCode(code);
      let message = MESSAGES[codeName] ?? 'Syntax error.';
      if (
        !allowComments &&
        (codeName === 'ValueExpected' || codeName === 'PropertyNameExpected') &&
        followsComma(text, offset)
      ) {
        message = 'A trailing comma is not allowed in this file type.';
      }
      issues.push({ severity: 'error', message, line: line + 1, column: column + 1 });
    },
  };

  try {
    visit(text, visitor, {
      disallowComments: !allowComments,
      allowTrailingComma: allowComments,
      allowEmptyContent: false,
    });
  } catch (error) {
    if (error instanceof TooManyNodes) return { model: null, issues, tooLarge: true, maxNodes };
    if (error instanceof RangeError) {
      issues.push({
        severity: 'error',
        message: 'The file is nested too deeply to show as a tree.',
        line: 0,
        column: 0,
      });
      return { model: null, issues, tooLarge: false, maxNodes };
    }
    throw error;
  }
  return { model: builder.build(), issues, tooLarge: false, maxNodes };
}
