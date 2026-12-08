/** C0 and C1 controls and the bidirectional marks and overrides that could disguise a name. */
function isUnsafe(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/**
 * Text from the network made safe to show: unsafe characters removed,
 * whitespace trimmed, at most `max` characters. Null when nothing is left.
 */
export function cleanText(text: string, max: number): string | null {
  let kept = '';
  for (const char of text) {
    if (!isUnsafe(char.codePointAt(0) ?? 0)) kept += char;
  }
  const clean = kept.trim().slice(0, max);
  return clean === '' ? null : clean;
}
