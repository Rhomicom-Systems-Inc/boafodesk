import {
  API_SPEC_MAX_NODES,
  API_SPEC_TEXT_MAX_BYTES,
  API_SPEC_YAML_MAX_ALIASES,
} from '@boafodesk/contracts';
import { parse as parseYaml, YAMLParseError } from 'yaml';
import { ApiFailure } from '../host/errors';
import { clip } from './text';

/** Deepest nesting accepted, so later walks cannot run out of stack. */
export const SPEC_MAX_DEPTH = 500;

/**
 * Parses spec text, JSON or YAML, with the size, alias and node budgets.
 * Fails with spec-too-large or parse-error.
 */
export function parseSpecText(text: string): unknown {
  if (Buffer.byteLength(text, 'utf8') > API_SPEC_TEXT_MAX_BYTES) {
    throw new ApiFailure({
      code: 'spec-too-large',
      what: 'document',
      limit: API_SPEC_TEXT_MAX_BYTES,
    });
  }
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const first = source.trimStart()[0];
  const value = first === '{' || first === '[' ? parseJson(source) : parseYamlText(source);
  checkNodes(value);
  return value;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Not valid JSON';
    const position = /position (\d+)/.exec(message);
    const line = position ? text.slice(0, Number(position[1])).split('\n').length : null;
    throw new ApiFailure({ code: 'parse-error', message: clip(message, 1024), line });
  }
}

function parseYamlText(text: string): unknown {
  try {
    return parseYaml(text, {
      maxAliasCount: API_SPEC_YAML_MAX_ALIASES,
      logLevel: 'error',
      prettyErrors: true,
    }) as unknown;
  } catch (error) {
    if (error instanceof Error && /alias count/i.test(error.message)) {
      throw new ApiFailure({
        code: 'spec-too-large',
        what: 'aliases',
        limit: API_SPEC_YAML_MAX_ALIASES,
      });
    }
    if (error instanceof YAMLParseError) {
      throw new ApiFailure({
        code: 'parse-error',
        message: clip(error.message.split('\n')[0] ?? 'Not valid YAML', 1024),
        line: error.linePos?.[0]?.line ?? null,
      });
    }
    throw new ApiFailure({ code: 'parse-error', message: 'Not valid YAML', line: null });
  }
}

/**
 * Counts nodes after parsing, so YAML aliases count once per use. Fails
 * past API_SPEC_MAX_NODES, on nesting deeper than SPEC_MAX_DEPTH, and on a
 * document that contains itself (a YAML alias inside its own anchor).
 */
export function checkNodes(root: unknown): void {
  let count = 0;
  const open = new Set<object>();
  const visit = (node: unknown, depth: number): void => {
    count += 1;
    if (count > API_SPEC_MAX_NODES) {
      throw new ApiFailure({ code: 'spec-too-large', what: 'nodes', limit: API_SPEC_MAX_NODES });
    }
    if (node === null || typeof node !== 'object') return;
    if (depth > SPEC_MAX_DEPTH) {
      throw new ApiFailure({
        code: 'parse-error',
        message: 'The document is nested too deeply',
        line: null,
      });
    }
    if (open.has(node)) {
      throw new ApiFailure({
        code: 'parse-error',
        message: 'The document contains itself',
        line: null,
      });
    }
    open.add(node);
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) visit(child, depth + 1);
    open.delete(node);
  };
  visit(root, 0);
}
