import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import { $nodeSchema, $remark } from '@milkdown/kit/utils';

/*
 * Math support for M0: `$$` blocks and `$` inline spans parse into nodes of
 * their own, so the serializer writes their source back unchanged instead of
 * escaping it as text. Rendering arrives in M1.
 *
 * The syntax is read by a small micromark extension. micromark and mdast
 * types are not direct dependencies, so the few shapes used here are
 * declared locally.
 */

type Code = number | null;
type State = (code: Code) => State | undefined;

interface Point {
  line: number;
}

interface Token {
  type: string;
  start: Point;
  end: Point;
}

interface Effects {
  enter(type: string): Token;
  exit(type: string): Token;
  consume(code: Code): void;
  attempt(construct: Construct, ok: State, nok: State): State;
  check(construct: Construct, ok: State, nok: State): State;
}

interface TokenizeContext {
  interrupt?: boolean;
  parser: { lazy: Record<number, boolean> };
  now(): Point;
}

type Tokenizer = (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;

interface Construct {
  name?: string;
  tokenize: Tokenizer;
  partial?: boolean;
  concrete?: boolean;
  previous?: (this: TokenizeContext, code: Code) => boolean;
}

interface MdastNode {
  type: string;
  value?: string;
  fence?: string;
  children?: MdastNode[];
}

interface FromMarkdownContext {
  stack: MdastNode[];
  data: Record<string, unknown>;
  enter(node: MdastNode, token: Token): void;
  exit(token: Token): void;
  sliceSerialize(token: Token): string;
}

type FromMarkdownHandle = (this: FromMarkdownContext, token: Token) => void;

const DOLLAR = 36;
const BACKSLASH = 92;

const isLineEnding = (code: Code): boolean => code !== null && code < -2;
const isSpace = (code: Code): boolean => code === -2 || code === -1 || code === 32;
const isWhitespace = (code: Code): boolean => isLineEnding(code) || isSpace(code);
const isDigit = (code: Code): boolean => code !== null && code >= 48 && code <= 57;

/** Succeeds when the next line exists and is not a lazy continuation line. */
const nonLazyLine: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const lineStart: State = (code) => (this.parser.lazy[this.now().line] ? nok(code) : ok(code));
    return (code) => {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return lineStart;
    };
  },
};

/**
 * A math block: a line of two or more `$`, the lines of the formula, and a
 * closing line with at least as many `$`. An unclosed block runs to the end
 * of its container, like a code fence.
 */
const mathFlow: Construct = {
  name: 'mathFlow',
  concrete: true,
  tokenize(effects, ok, nok) {
    let size = 0;

    const closingFence: Construct = {
      partial: true,
      tokenize(effects, ok, nok) {
        let closeSize = 0;
        const trail: State = (code) => {
          if (isSpace(code)) {
            effects.consume(code);
            return trail;
          }
          if (code === null || isLineEnding(code)) {
            effects.exit('mathFlowFence');
            return ok(code);
          }
          return nok(code);
        };
        const sequence: State = (code) => {
          if (code === DOLLAR) {
            effects.consume(code);
            closeSize++;
            return sequence;
          }
          if (closeSize < size) return nok(code);
          effects.exit('mathFlowFenceSequence');
          return trail(code);
        };
        const before: State = (code) => {
          if (isSpace(code)) {
            effects.consume(code);
            return before;
          }
          if (code !== DOLLAR) return nok(code);
          effects.enter('mathFlowFenceSequence');
          return sequence(code);
        };
        return (code) => {
          effects.enter('mathFlowFence');
          return before(code);
        };
      },
    };

    const after: State = (code) => {
      effects.exit('mathFlow');
      return ok(code);
    };
    const lineValue: State = (code) => {
      if (code === null || isLineEnding(code)) {
        effects.exit('mathFlowValue');
        return atLineEnd(code);
      }
      effects.consume(code);
      return lineValue;
    };
    const lineStart: State = (code) => {
      if (code === null || isLineEnding(code)) return atLineEnd(code);
      effects.enter('mathFlowValue');
      return lineValue(code);
    };
    const atNonLazyBreak: State = (code) => {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return effects.attempt(closingFence, after, lineStart);
    };
    const atLineEnd: State = (code) => {
      if (code === null) return after(code);
      return effects.check(nonLazyLine, atNonLazyBreak, after)(code);
    };
    const afterOpen: State = (code) => {
      if (isSpace(code)) {
        effects.consume(code);
        return afterOpen;
      }
      if (code !== null && !isLineEnding(code)) return nok(code);
      effects.exit('mathFlowFence');
      return this.interrupt ? ok(code) : atLineEnd(code);
    };
    const openSequence: State = (code) => {
      if (code === DOLLAR) {
        effects.consume(code);
        size++;
        return openSequence;
      }
      if (size < 2) return nok(code);
      effects.exit('mathFlowFenceSequence');
      return afterOpen(code);
    };
    return (code) => {
      effects.enter('mathFlow');
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      return openSequence(code);
    };
  },
};

/**
 * Inline math: `$...$` or `$$...$$`. The opening run must be followed by a
 * non-space character, and the closing run must follow a non-space
 * character and, for a single `$`, must not be followed by a digit. This
 * keeps prices such as "$5 and $6" as text.
 */
const mathText: Construct = {
  name: 'mathText',
  previous(code) {
    return code !== DOLLAR;
  },
  tokenize(effects, ok, nok) {
    let openSize = 0;
    let closeSize = 0;
    let previous: Code = null;
    let sequence: Token | undefined;

    const closeSequence: State = (code) => {
      if (code === DOLLAR) {
        effects.consume(code);
        closeSize++;
        return closeSequence;
      }
      if (sequence && closeSize === openSize && !(openSize === 1 && isDigit(code))) {
        effects.exit('mathTextSequence');
        effects.exit('mathText');
        return ok(code);
      }
      // Not a closing run after all: it is part of the formula.
      effects.exit('mathTextSequence');
      if (sequence) sequence.type = 'mathTextData';
      previous = DOLLAR;
      effects.enter('mathTextData');
      return data(code);
    };
    const escaped: State = (code) => {
      if (code === null) return nok(code);
      effects.consume(code);
      previous = code;
      return data;
    };
    const data: State = (code) => {
      if (code === null) return nok(code);
      if (code === DOLLAR && !isWhitespace(previous)) {
        effects.exit('mathTextData');
        sequence = effects.enter('mathTextSequence');
        closeSize = 0;
        return closeSequence(code);
      }
      effects.consume(code);
      previous = code;
      return code === BACKSLASH ? escaped : data;
    };
    const openSequence: State = (code) => {
      if (code === DOLLAR) {
        effects.consume(code);
        openSize++;
        return openSequence;
      }
      if (openSize > 2 || code === null || isWhitespace(code)) return nok(code);
      effects.exit('mathTextSequence');
      effects.enter('mathTextData');
      return data(code);
    };
    return (code) => {
      effects.enter('mathText');
      effects.enter('mathTextSequence');
      return openSequence(code);
    };
  },
};

interface FlowState {
  node: MdastNode;
  firstLine: number;
  closeLine?: number;
  lastLine: number;
  lines: Map<number, string>;
}

const FLOW_KEY = 'boafodeskMathFlow';

const enterMathFlow: FromMarkdownHandle = function (token) {
  const node: MdastNode = { type: 'math', value: '', fence: '$$' };
  const state: FlowState = {
    node,
    firstLine: token.start.line,
    lastLine: token.end.line,
    lines: new Map(),
  };
  this.data[FLOW_KEY] = state;
  this.enter(node, token);
};

const exitMathFlowSequence: FromMarkdownHandle = function (token) {
  const state = this.data[FLOW_KEY] as FlowState | undefined;
  if (!state) return;
  if (token.start.line === state.firstLine) state.node.fence = this.sliceSerialize(token);
  else state.closeLine = token.start.line;
};

const exitMathFlowValue: FromMarkdownHandle = function (token) {
  const state = this.data[FLOW_KEY] as FlowState | undefined;
  if (!state) return;
  state.lines.set(token.start.line, this.sliceSerialize(token));
};

const exitMathFlow: FromMarkdownHandle = function (token) {
  const state = this.data[FLOW_KEY] as FlowState | undefined;
  if (state) {
    const last = state.closeLine === undefined ? token.end.line : state.closeLine - 1;
    const lines: string[] = [];
    for (let line = state.firstLine + 1; line <= last; line++) {
      lines.push(state.lines.get(line) ?? '');
    }
    state.node.value = lines.join('\n');
    delete this.data[FLOW_KEY];
  }
  this.exit(token);
};

const enterMathText: FromMarkdownHandle = function (token) {
  this.enter({ type: 'inlineMath', value: '', fence: '' }, token);
};

const exitMathTextSequence: FromMarkdownHandle = function (token) {
  const node = this.stack[this.stack.length - 1];
  if (node && node.type === 'inlineMath' && node.fence === '') {
    node.fence = this.sliceSerialize(token);
  }
};

const exitMathTextData: FromMarkdownHandle = function (token) {
  const node = this.stack[this.stack.length - 1];
  if (node && node.type === 'inlineMath') node.value += this.sliceSerialize(token);
};

const exitMathText: FromMarkdownHandle = function (token) {
  this.exit(token);
};

const mathSyntax = {
  flow: { [DOLLAR]: mathFlow },
  text: { [DOLLAR]: mathText },
};

const mathFromMarkdown = {
  enter: { mathFlow: enterMathFlow, mathText: enterMathText },
  exit: {
    mathFlow: exitMathFlow,
    mathFlowFenceSequence: exitMathFlowSequence,
    mathFlowValue: exitMathFlowValue,
    mathText: exitMathText,
    mathTextSequence: exitMathTextSequence,
    mathTextData: exitMathTextData,
  },
};

const mathToMarkdown = {
  handlers: {
    math: (node: MdastNode) => {
      const fence = node.fence || '$$';
      return node.value ? `${fence}\n${node.value}\n${fence}` : `${fence}\n${fence}`;
    },
    inlineMath: (node: MdastNode) => {
      const fence = node.fence || '$';
      return `${fence}${node.value ?? ''}${fence}`;
    },
  },
};

function addTo(data: Record<string, unknown>, key: string, value: unknown): void {
  const list = data[key];
  if (Array.isArray(list)) list.push(value);
  else data[key] = [value];
}

/** A remark plugin that adds the math syntax to the parser and the serializer. */
function remarkMath(this: { data(): object }): void {
  const data = this.data() as Record<string, unknown>;
  addTo(data, 'micromarkExtensions', mathSyntax);
  addTo(data, 'fromMarkdownExtensions', mathFromMarkdown);
  addTo(data, 'toMarkdownExtensions', mathToMarkdown);
}

export const remarkMathPlugin = $remark('boafodeskMath', () => remarkMath);

/** A math block. Its text is the formula source, edited like code. */
export const mathBlockSchema = $nodeSchema('math_block', () => ({
  content: 'text*',
  group: 'block',
  marks: '',
  code: true,
  defining: true,
  attrs: { fence: { default: '$$', validate: 'string' } },
  parseDOM: [{ tag: 'pre[data-type="math-block"]', preserveWhitespace: 'full' }],
  toDOM: () => ['pre', { 'data-type': 'math-block' }, ['code', 0]],
  parseMarkdown: {
    match: ({ type }) => type === 'math',
    runner: (state, node, type) => {
      const value = typeof node.value === 'string' ? node.value : '';
      const fence = typeof node['fence'] === 'string' ? node['fence'] : '$$';
      state.openNode(type, { fence });
      if (value) state.addText(value);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_block',
    runner: (state, node) => {
      state.addNode('math', undefined, node.textContent, { fence: node.attrs['fence'] });
    },
  },
}));

/** Inline math. An atom for M0: it keeps its source and shows it as code. */
export const mathInlineSchema = $nodeSchema('math_inline', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: {
    value: { default: '', validate: 'string' },
    fence: { default: '$', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'span[data-type="math-inline"]',
      getAttrs: (dom) => ({ value: dom instanceof HTMLElement ? (dom.textContent ?? '') : '' }),
    },
  ],
  toDOM: (node) => ['span', { 'data-type': 'math-inline' }, String(node.attrs['value'])],
  parseMarkdown: {
    match: ({ type }) => type === 'inlineMath',
    runner: (state, node, type) => {
      const value = typeof node.value === 'string' ? node.value : '';
      const fence = typeof node['fence'] === 'string' ? node['fence'] : '$';
      state.addNode(type, { value, fence });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_inline',
    runner: (state, node) => {
      state.addNode('inlineMath', undefined, String(node.attrs['value']), {
        fence: node.attrs['fence'],
      });
    },
  },
}));

export const math: MilkdownPlugin[] = [remarkMathPlugin, mathBlockSchema, mathInlineSchema].flat();
