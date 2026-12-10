import { UserFacingError } from '@boafodesk/contracts';

/** Node's error codes, which reach us as "ENOENT: no such file ..." text. */
const KNOWN: readonly [RegExp, string][] = [
  [/^ENOENT\b/, 'The file or folder was not found.'],
  [/^(?:EACCES|EPERM)\b/, 'Permission denied.'],
  [/^EEXIST\b/, 'A file or folder with that name already exists.'],
  [/^ENOTEMPTY\b/, 'The folder is not empty.'],
  [/^(?:ENOSPC|EDQUOT)\b/, 'There is not enough space.'],
];

/**
 * Turns an error from a file operation into a message for the user: a short
 * sentence for Node's error codes, otherwise the engine's or server's own
 * message, which is already readable and names only the user's own files.
 */
export function fileErrorForUser(error: unknown): UserFacingError {
  if (error instanceof UserFacingError) return error;
  const message = error instanceof Error ? error.message : String(error);
  for (const [pattern, text] of KNOWN) if (pattern.test(message)) return new UserFacingError(text);
  return new UserFacingError(message || 'The operation failed.');
}

/** Runs `work`, turning any error it throws into one the user can read. */
export async function asFileError<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw fileErrorForUser(error);
  }
}
