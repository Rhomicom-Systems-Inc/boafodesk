/**
 * A name a server sent for a folder entry is only used to build a local or
 * remote path if it is one plain path segment. A hostile server could
 * otherwise send "../x" and make a download write outside the chosen folder.
 * The same rule as packages/ssh uses for SFTP downloads, kept here so the
 * engine does not depend on that package.
 */
export function isSafeName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  );
}
