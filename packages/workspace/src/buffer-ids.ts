/**
 * Every `bufferId` string found anywhere in tab states. Tab states are owned
 * by their kinds, so the walk does not assume a shape.
 */
export function collectBufferIds(states: readonly unknown[]): Set<string> {
  const found = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 20 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'bufferId' && typeof child === 'string') found.add(child);
      else visit(child, depth + 1);
    }
  };
  for (const state of states) visit(state, 0);
  return found;
}
