import { isUserFacingError, UserFacingError } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { asFileError, fileErrorForUser } from './file-errors';

describe('fileErrorForUser', () => {
  it('turns common causes into short sentences', () => {
    expect(fileErrorForUser(new Error("ENOENT: no such file, open '/x'")).message).toBe(
      'The file or folder was not found.',
    );
    expect(fileErrorForUser(new Error("EACCES: permission denied, open '/x'")).message).toBe(
      'Permission denied.',
    );
    expect(fileErrorForUser(new Error("EEXIST: file already exists, mkdir '/x'")).message).toBe(
      'A file or folder with that name already exists.',
    );
  });

  it('keeps other messages and passes user-facing errors through', () => {
    const own = new UserFacingError('Kept');
    expect(fileErrorForUser(own)).toBe(own);
    const other = fileErrorForUser(new Error('Server said no'));
    expect(isUserFacingError(other)).toBe(true);
    expect(other.message).toBe('Server said no');
  });

  it('wraps thrown errors from work', async () => {
    await expect(
      asFileError(() => {
        throw new Error('ENOSPC: no space left on device');
      }),
    ).rejects.toThrow('There is not enough space.');
    await expect(asFileError(() => 5)).resolves.toBe(5);
  });
});
