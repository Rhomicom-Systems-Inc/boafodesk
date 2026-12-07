/**
 * True when pasting `text` would put a line break into the terminal. A single
 * line that ends with a line break counts: the shell would run it at once.
 */
export function hasMultipleLines(text: string): boolean {
  return /[\r\n]/.test(text);
}

/** The number of lines in `text`, not counting one empty line after a final line break. */
export function countLines(text: string): number {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}
