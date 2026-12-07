/**
 * Fuzzy matching for the command palette and go to anything. A query matches
 * when its characters appear in the target in order. The score rewards
 * matches at the start of a word or path segment, runs of consecutive
 * characters and exact case, and charges for gaps.
 */

export interface FuzzyMatch {
  readonly score: number;
  /** Positions in the target of each query character, ascending. */
  readonly indices: readonly number[];
}

const BASE = 10;
const CASE_MATCH = 1;
const CONSECUTIVE = 12;
const GAP_START = 3;
const GAP_STEP = 0.5;
const LEADING_STEP = 0.1;
const NEG = Number.NEGATIVE_INFINITY;

function boundaryBonus(target: string, index: number): number {
  if (index === 0) return 10;
  const prev = target.charAt(index - 1);
  const char = target.charAt(index);
  if (prev === '/' || prev === '\\') return 10;
  if (prev === ' ' || prev === '-' || prev === '_' || prev === '.' || prev === ':') return 7;
  if (prev !== prev.toUpperCase() && char !== char.toLowerCase()) return 6;
  return 0;
}

/** Returns the best alignment of `query` in `target`, or null if it is not a subsequence. */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '');
  const m = q.length;
  const n = target.length;
  if (m === 0) return { score: 0, indices: [] };
  if (m > n) return null;
  const qLower = q.toLowerCase();
  const tLower = target.toLowerCase();

  // Cheap subsequence test first. Most targets fail here.
  let scan = 0;
  for (let i = 0; i < m; i++) {
    scan = tLower.indexOf(qLower.charAt(i), scan);
    if (scan === -1) return null;
    scan++;
  }

  // score[i][j]: best score with query char i placed on target char j.
  const score: Float64Array[] = [];
  const back: Int32Array[] = [];
  for (let i = 0; i < m; i++) {
    const row = new Float64Array(n).fill(NEG);
    const source = new Int32Array(n).fill(-1);
    // Best previous-row score for a gapped (non-adjacent) predecessor.
    let bestGap = NEG;
    let bestGapAt = -1;
    for (let j = 0; j < n; j++) {
      if (i > 0 && j >= 2) {
        const candidate = (score[i - 1] as Float64Array)[j - 2] as number;
        if (candidate !== NEG && candidate + GAP_STEP * (j - 2) > bestGap) {
          bestGap = candidate + GAP_STEP * (j - 2);
          bestGapAt = j - 2;
        }
      }
      if (tLower.charAt(j) !== qLower.charAt(i)) continue;
      const own =
        BASE + (target.charAt(j) === q.charAt(i) ? CASE_MATCH : 0) + boundaryBonus(target, j);
      if (i === 0) {
        row[j] = own - LEADING_STEP * j;
        continue;
      }
      let best = NEG;
      let bestFrom = -1;
      const adjacent = j > 0 ? ((score[i - 1] as Float64Array)[j - 1] as number) : NEG;
      if (adjacent !== NEG) {
        best = adjacent + CONSECUTIVE;
        bestFrom = j - 1;
      }
      if (bestGap !== NEG) {
        const viaGap = bestGap - GAP_START - GAP_STEP * (j - 2);
        if (viaGap > best) {
          best = viaGap;
          bestFrom = bestGapAt;
        }
      }
      if (best !== NEG) {
        row[j] = best + own;
        source[j] = bestFrom;
      }
    }
    score.push(row);
    back.push(source);
  }

  const last = score[m - 1] as Float64Array;
  let end = -1;
  let bestScore = NEG;
  for (let j = 0; j < n; j++) {
    if ((last[j] as number) > bestScore) {
      bestScore = last[j] as number;
      end = j;
    }
  }
  if (end === -1) return null;
  const indices = new Array<number>(m);
  let at = end;
  for (let i = m - 1; i >= 0; i--) {
    indices[i] = at;
    at = (back[i] as Int32Array)[at] as number;
  }
  return { score: bestScore, indices };
}

/**
 * Like fuzzyMatch for a relative path. Prefers matches inside the file name,
 * an exact file name most, and shorter paths.
 */
export function fuzzyMatchPath(query: string, path: string): FuzzyMatch | null {
  const match = fuzzyMatch(query, path);
  if (!match || match.indices.length === 0) return match;
  const nameStart = path.lastIndexOf('/') + 1;
  const name = path.slice(nameStart).toLowerCase();
  const compact = query.replace(/\s+/g, '').toLowerCase();
  let score = match.score - path.length * 0.05;
  if ((match.indices[0] as number) >= nameStart) score += 20;
  if (name === compact) score += 100;
  else if (name.startsWith(compact)) score += 30;
  return { score, indices: match.indices };
}

export interface Ranked<T> {
  readonly item: T;
  readonly match: FuzzyMatch;
}

/** Filters `items` by the query and sorts the best first. Ties keep their original order. */
export function rankFuzzy<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
  matcher: (query: string, target: string) => FuzzyMatch | null = fuzzyMatch,
): Ranked<T>[] {
  const ranked: { item: T; match: FuzzyMatch; order: number }[] = [];
  items.forEach((item, order) => {
    const match = matcher(query, text(item));
    if (match) ranked.push({ item, match, order });
  });
  ranked.sort((a, b) => b.match.score - a.match.score || a.order - b.order);
  return ranked.map(({ item, match }) => ({ item, match }));
}
