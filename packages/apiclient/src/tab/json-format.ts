/**
 * Re-indents JSON text without parsing numbers, so a large integer keeps its
 * digits. Returns null when the text is not valid JSON. The caller checks
 * the size limit first.
 */
export function prettyJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  let out = '';
  let depth = 0;
  let i = 0;
  const newline = (): string => `\n${'  '.repeat(depth)}`;
  const nextSignificant = (from: number): string => {
    let j = from;
    while (j < text.length && /\s/.test(text.charAt(j))) j += 1;
    return text.charAt(j);
  };
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === '"') {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== '"') j += text.charAt(j) === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']';
      if (nextSignificant(i + 1) === close) {
        out += char + close;
        i = text.indexOf(close, i + 1) + 1;
        continue;
      }
      depth += 1;
      out += char + newline();
    } else if (char === '}' || char === ']') {
      depth -= 1;
      out += newline() + char;
    } else if (char === ',') out += `,${newline()}`;
    else if (char === ':') out += ': ';
    else if (!/\s/.test(char)) out += char;
    i += 1;
  }
  return out;
}
