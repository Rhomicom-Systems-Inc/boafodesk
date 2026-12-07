/**
 * OpenSSH host patterns: "*" matches any run of characters, "?" matches one
 * character, everything else matches itself. Used by ssh_config and
 * known_hosts.
 */
export function matchPattern(text: string, pattern: string): boolean {
  let t = 0;
  let p = 0;
  let starAt = -1;
  let resumeAt = 0;
  while (t < text.length) {
    const pc = pattern[p];
    if (pc !== undefined && pc !== '*' && (pc === '?' || pc === text[t])) {
      t++;
      p++;
    } else if (pc === '*') {
      starAt = p++;
      resumeAt = t;
    } else if (starAt !== -1) {
      p = starAt + 1;
      t = ++resumeAt;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/**
 * Matches a comma-separated pattern list. True when at least one plain
 * pattern matches and no "!"-negated pattern does, as OpenSSH's
 * match_pattern_list does. With `ignoreCase` both sides are lowercased.
 */
export function matchPatternList(text: string, list: string, ignoreCase: boolean): boolean {
  const subject = ignoreCase ? text.toLowerCase() : text;
  let matched = false;
  for (const raw of list.split(',')) {
    const negated = raw.startsWith('!');
    let pattern = negated ? raw.slice(1) : raw;
    if (ignoreCase) pattern = pattern.toLowerCase();
    if (pattern === '') continue;
    if (matchPattern(subject, pattern)) {
      if (negated) return false;
      matched = true;
    }
  }
  return matched;
}

/** True if a pattern names exactly one host: no wildcard and no negation. */
export function isConcreteHost(pattern: string): boolean {
  return pattern !== '' && !pattern.startsWith('!') && !/[*?]/.test(pattern);
}
