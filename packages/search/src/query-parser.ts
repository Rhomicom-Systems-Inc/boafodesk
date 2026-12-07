/** What the text typed into go to anything asks for. */
export type GoToQuery =
  | {
      readonly kind: 'file';
      readonly query: string;
      readonly line?: number;
      readonly column?: number;
    }
  | { readonly kind: 'line'; readonly line: number | null; readonly column?: number }
  | { readonly kind: 'symbol'; readonly query: string }
  | { readonly kind: 'command'; readonly query: string };

function positive(text: string | undefined): number | undefined {
  if (text === undefined || text === '') return undefined;
  const value = Number.parseInt(text, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Reads the prefix of a go to anything query: ">" commands, "@" symbols,
 * ":42" or ":42:7" a line, and "name.ts:42" a file at a line.
 */
export function parseGoToQuery(text: string): GoToQuery {
  if (text.startsWith('>')) return { kind: 'command', query: text.slice(1).trimStart() };
  if (text.startsWith('@')) return { kind: 'symbol', query: text.slice(1).trim() };
  if (text.startsWith(':')) {
    const match = /^:\s*(\d*)(?::(\d*))?\s*$/.exec(text);
    const line = positive(match?.[1]);
    const column = positive(match?.[2]);
    return {
      kind: 'line',
      line: line ?? null,
      ...(line !== undefined && column !== undefined ? { column } : {}),
    };
  }
  const match = /^(.*?\S)\s*:(\d+)(?::(\d+))?\s*$/.exec(text);
  const line = positive(match?.[2]);
  if (match && line !== undefined) {
    const column = positive(match[3]);
    return {
      kind: 'file',
      query: (match[1] as string).trim(),
      line,
      ...(column !== undefined ? { column } : {}),
    };
  }
  return { kind: 'file', query: text.trim().replace(/:$/, '') };
}
