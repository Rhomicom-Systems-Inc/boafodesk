import { DOMParser, ParseError } from '@xmldom/xmldom';
import { TREE_VIEW_MAX_XML_NODES } from '@boafodesk/contracts';
import { decodeBytes, UnsupportedEncodingError } from './decode';
import {
  ModelBuilder,
  NodeKind,
  TooManyNodes,
  type TreeIssue,
  type TreeParseResult,
} from './tree-model';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const PROCESSING_INSTRUCTION_NODE = 7;
const COMMENT_NODE = 8;
const DOCUMENT_TYPE_NODE = 10;

/** Counts tags, comments, instructions and CDATA sections: each one is at least one node. */
function countMarkup(text: string): number {
  let count = 0;
  let at = text.indexOf('<');
  while (at >= 0) {
    if (text.charCodeAt(at + 1) !== 47) count += 1;
    at = text.indexOf('<', at + 1);
  }
  return count;
}

interface Located {
  readonly lineNumber?: number;
  readonly columnNumber?: number;
}

interface Frame {
  readonly node: ChildNode;
  readonly parent: number;
}

/** The members of the DOM the walk reads. xmldom's node types are broader than that. */
interface DomNode extends Located {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly firstChild: DomNode | null;
  readonly nextSibling: DomNode | null;
}
type ChildNode = DomNode;

interface DomElement extends DomNode {
  readonly namespaceURI: string | null;
  readonly attributes: {
    readonly length: number;
    item(index: number): { readonly name: string; readonly value: string } | null;
  };
}

interface DomDoctype extends DomNode {
  readonly name: string;
  readonly publicId: string;
  readonly systemId: string;
}

function doctypeSummary(doctype: DomDoctype): string {
  if (doctype.publicId) return `PUBLIC "${doctype.publicId}" "${doctype.systemId}"`;
  if (doctype.systemId) return `SYSTEM "${doctype.systemId}"`;
  return '';
}

function countNewlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) count += 1;
  return count;
}

/**
 * Parses XML into a tree model. Nothing outside the bytes is ever read: xmldom
 * has no code that fetches a URL or opens a file, so an external entity, an
 * external DTD, an XInclude and a stylesheet instruction stay plain nodes. It
 * also replaces only the five predefined entities, so an entity declared in
 * the file is not expanded and a "billion laughs" file stays small.
 */
export function parseXml(bytes: Uint8Array, maxNodes = TREE_VIEW_MAX_XML_NODES): TreeParseResult {
  const issues: TreeIssue[] = [];
  let text: string;
  try {
    const decoded = decodeBytes(bytes, 'xml');
    text = decoded.text;
    if (decoded.lossy) {
      issues.push({
        severity: 'warning',
        message: `Some bytes are not valid ${decoded.encoding} and were replaced.`,
        line: 0,
        column: 0,
      });
    }
  } catch (error) {
    if (error instanceof UnsupportedEncodingError) {
      return {
        model: null,
        tooLarge: false,
        maxNodes,
        issues: [{ severity: 'error', message: error.message, line: 1, column: 1 }],
      };
    }
    throw error;
  }

  // Counts each tag, comment, instruction and CDATA section. Attributes and text nodes are
  // not counted here, so this only under-counts a file. It rejects a huge file before the DOM
  // is built, and the model builder enforces the exact cap.
  if (countMarkup(text) > maxNodes) return { model: null, issues, tooLarge: true, maxNodes };

  let fatal = false;
  const parser = new DOMParser({
    locator: true,
    onError: (level, message, context: { locator?: Located }) => {
      const line = context.locator?.lineNumber ?? 0;
      const column = context.locator?.columnNumber ?? 0;
      if (level === 'fatalError') fatal = true;
      issues.push({ severity: level === 'warning' ? 'warning' : 'error', message, line, column });
    },
  });

  let document: DomNode;
  try {
    document = parser.parseFromString(text, 'text/xml') as unknown as DomNode;
  } catch (error) {
    if (!fatal) {
      const located = error instanceof ParseError ? (error.locator as Located | undefined) : null;
      issues.push({
        severity: 'error',
        message: error instanceof Error ? error.message : String(error),
        line: located?.lineNumber ?? 0,
        column: located?.columnNumber ?? 0,
      });
    }
    return { model: null, issues, tooLarge: false, maxNodes };
  }

  const builder = new ModelBuilder('xml', maxNodes);
  try {
    // A stack, not recursion: a file nested a hundred thousand deep must not overflow.
    const stack: Frame[] = [];
    const pushChildren = (parentNode: DomNode, parent: number): void => {
      const children: DomNode[] = [];
      for (let child = parentNode.firstChild; child; child = child.nextSibling) {
        children.push(child);
      }
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: children[i]!, parent });
      }
    };
    pushChildren(document, 0);
    while (stack.length > 0) {
      const { node, parent } = stack.pop()!;
      const line = node.lineNumber ?? 0;
      const column = node.columnNumber ?? 0;
      switch (node.nodeType) {
        case ELEMENT_NODE: {
          const element = node as DomElement;
          const id = builder.add(
            parent,
            NodeKind.Element,
            element.nodeName,
            element.namespaceURI,
            line,
            column,
          );
          for (let i = 0; i < element.attributes.length; i += 1) {
            const attribute = element.attributes.item(i);
            if (attribute) {
              builder.add(id, NodeKind.Attribute, attribute.name, attribute.value, line, column);
            }
          }
          pushChildren(element, id);
          break;
        }
        case TEXT_NODE: {
          const data = node.nodeValue ?? '';
          if (data.trim() === '') break;
          // xmldom reports where a text node starts, including leading blank space.
          // The row points at the first visible character.
          const leading = data.length - data.trimStart().length;
          builder.add(
            parent,
            NodeKind.Text,
            null,
            data.trim(),
            line + countNewlines(data.slice(0, leading)),
            column,
          );
          break;
        }
        case CDATA_SECTION_NODE: {
          const data = node.nodeValue ?? '';
          builder.add(parent, NodeKind.CData, null, data, line, column);
          break;
        }
        case COMMENT_NODE:
          builder.add(parent, NodeKind.Comment, null, node.nodeValue ?? '', line, column);
          break;
        case PROCESSING_INSTRUCTION_NODE:
          builder.add(
            parent,
            NodeKind.Instruction,
            node.nodeName,
            node.nodeValue ?? '',
            line,
            column,
          );
          break;
        case DOCUMENT_TYPE_NODE: {
          const doctype = node as DomDoctype;
          builder.add(
            parent,
            NodeKind.Doctype,
            doctype.name,
            doctypeSummary(doctype),
            line,
            column,
          );
          break;
        }
        default:
          break;
      }
    }
  } catch (error) {
    if (error instanceof TooManyNodes) return { model: null, issues, tooLarge: true, maxNodes };
    throw error;
  }
  return { model: builder.build(), issues, tooLarge: false, maxNodes };
}
