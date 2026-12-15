import { TREE_VIEW_MAX_NODES } from '@boafodesk/contracts';

export type TreeFormat = 'xml' | 'json';

/** What a node is. XML and JSON kinds share one numbering so the model is one flat shape. */
export const NodeKind = {
  Document: 0,
  Element: 1,
  Attribute: 2,
  Text: 3,
  CData: 4,
  Comment: 5,
  Instruction: 6,
  Doctype: 7,
  Object: 8,
  Array: 9,
  String: 10,
  Number: 11,
  Boolean: 12,
  Null: 13,
} as const;
export type NodeKindId = (typeof NodeKind)[keyof typeof NodeKind];

/** Bit in `TreeModel.flags`: the node's key appears more than once in its object. */
export const FLAG_REPEATED_KEY = 1;

/**
 * A parsed file as flat arrays, so a file with a million nodes costs a few
 * dozen bytes per node and travels from the worker without copying. Node 0 is
 * the document and is never shown; its children are the top rows. Node ids
 * follow document order, so a node's descendants come right after it.
 */
export interface TreeModel {
  readonly format: TreeFormat;
  readonly count: number;
  readonly kind: Uint8Array;
  readonly flags: Uint8Array;
  /** -1 for the document. */
  readonly parent: Int32Array;
  /** -1 when the node has no children. */
  readonly firstChild: Int32Array;
  /** -1 for the last child. */
  readonly nextSibling: Int32Array;
  readonly childCount: Uint32Array;
  /** Position among all siblings, from 0. */
  readonly index: Uint32Array;
  /** 1-based line and column of the node in the source text, 0 when unknown. */
  readonly line: Uint32Array;
  readonly column: Uint32Array;
  /** Index into `names`, or -1. An XML tag or attribute name, a JSON key, a target. */
  readonly nameId: Int32Array;
  /** Index into `values`, or -1. Text, attribute value, number as written, namespace. */
  readonly valueId: Int32Array;
  readonly names: readonly string[];
  readonly values: readonly string[];
}

export interface TreeIssue {
  readonly severity: 'error' | 'warning';
  readonly message: string;
  /** 1-based, 0 when unknown. */
  readonly line: number;
  readonly column: number;
}

/**
 * What the worker answers. `model` is null when no tree could be built: the
 * file is too large for the tree, or an XML file is not well formed. A JSON
 * file with errors still gets a model of what could be read.
 */
export interface TreeParseResult {
  readonly model: TreeModel | null;
  readonly issues: readonly TreeIssue[];
  readonly tooLarge: boolean;
  /** The node cap this parse used, for the message when `tooLarge` is set. */
  readonly maxNodes: number;
}

/** Thrown inside a builder when the node cap is reached, so the parse stops early. */
export class TooManyNodes extends Error {
  constructor() {
    super('Too many nodes');
    this.name = 'TooManyNodes';
  }
}

function grow<T extends Uint8Array | Int32Array | Uint32Array>(array: T, length: number): T {
  const next = new (array.constructor as new (length: number) => T)(length);
  next.set(array);
  return next;
}

/** Appends nodes in document order and keeps the child links. */
export class ModelBuilder {
  private capacity = 1024;
  private count_ = 0;
  private kind = new Uint8Array(this.capacity);
  private flags = new Uint8Array(this.capacity);
  private parent = new Int32Array(this.capacity);
  private firstChild = new Int32Array(this.capacity);
  private lastChild = new Int32Array(this.capacity);
  private nextSibling = new Int32Array(this.capacity);
  private childCount = new Uint32Array(this.capacity);
  private index = new Uint32Array(this.capacity);
  private line = new Uint32Array(this.capacity);
  private column = new Uint32Array(this.capacity);
  private nameId = new Int32Array(this.capacity);
  private valueId = new Int32Array(this.capacity);
  private readonly names: string[] = [];
  private readonly nameIds = new Map<string, number>();
  private readonly values: string[] = [];

  constructor(
    readonly format: TreeFormat,
    private readonly maxNodes = TREE_VIEW_MAX_NODES,
  ) {
    this.add(-1, NodeKind.Document, null, null, 0, 0);
  }

  get count(): number {
    return this.count_;
  }

  /** Adds a node as the last child of `parent`. Returns its id. Throws TooManyNodes past the cap. */
  add(
    parent: number,
    kind: NodeKindId,
    name: string | null,
    value: string | null,
    line: number,
    column: number,
    flags = 0,
  ): number {
    if (this.count_ >= this.maxNodes) throw new TooManyNodes();
    if (this.count_ === this.capacity) this.resize(this.capacity * 2);
    const id = this.count_++;
    this.kind[id] = kind;
    this.flags[id] = flags;
    this.parent[id] = parent;
    this.firstChild[id] = -1;
    this.lastChild[id] = -1;
    this.nextSibling[id] = -1;
    this.childCount[id] = 0;
    this.line[id] = line;
    this.column[id] = column;
    this.nameId[id] = name === null ? -1 : this.intern(name);
    if (value === null) {
      this.valueId[id] = -1;
    } else {
      this.valueId[id] = this.values.length;
      this.values.push(value);
    }
    if (parent >= 0) {
      this.index[id] = this.childCount[parent]!;
      this.childCount[parent]! += 1;
      const last = this.lastChild[parent]!;
      if (last < 0) this.firstChild[parent] = id;
      else this.nextSibling[last] = id;
      this.lastChild[parent] = id;
    } else {
      this.index[id] = 0;
    }
    return id;
  }

  setFlag(id: number, flag: number): void {
    this.flags[id]! |= flag;
  }

  private intern(name: string): number {
    const known = this.nameIds.get(name);
    if (known !== undefined) return known;
    const id = this.names.length;
    this.names.push(name);
    this.nameIds.set(name, id);
    return id;
  }

  private resize(capacity: number): void {
    this.capacity = capacity;
    this.kind = grow(this.kind, capacity);
    this.flags = grow(this.flags, capacity);
    this.parent = grow(this.parent, capacity);
    this.firstChild = grow(this.firstChild, capacity);
    this.lastChild = grow(this.lastChild, capacity);
    this.nextSibling = grow(this.nextSibling, capacity);
    this.childCount = grow(this.childCount, capacity);
    this.index = grow(this.index, capacity);
    this.line = grow(this.line, capacity);
    this.column = grow(this.column, capacity);
    this.nameId = grow(this.nameId, capacity);
    this.valueId = grow(this.valueId, capacity);
  }

  /** The finished model, with arrays cut to the node count. */
  build(): TreeModel {
    const n = this.count_;
    return {
      format: this.format,
      count: n,
      kind: this.kind.slice(0, n),
      flags: this.flags.slice(0, n),
      parent: this.parent.slice(0, n),
      firstChild: this.firstChild.slice(0, n),
      nextSibling: this.nextSibling.slice(0, n),
      childCount: this.childCount.slice(0, n),
      index: this.index.slice(0, n),
      line: this.line.slice(0, n),
      column: this.column.slice(0, n),
      nameId: this.nameId.slice(0, n),
      valueId: this.valueId.slice(0, n),
      names: this.names,
      values: this.values,
    };
  }
}

/** The buffers of a model, for the transfer list of postMessage. */
export function modelBuffers(model: TreeModel): ArrayBuffer[] {
  return [
    model.kind,
    model.flags,
    model.parent,
    model.firstChild,
    model.nextSibling,
    model.childCount,
    model.index,
    model.line,
    model.column,
    model.nameId,
    model.valueId,
  ].map((array) => array.buffer as ArrayBuffer);
}

export function nameOf(model: TreeModel, node: number): string {
  const id = model.nameId[node]!;
  return id < 0 ? '' : model.names[id]!;
}

export function valueOf(model: TreeModel, node: number): string {
  const id = model.valueId[node]!;
  return id < 0 ? '' : model.values[id]!;
}
