import { describe, expect, it } from 'vitest';
import {
  ipcFailureMessage,
  ipcInvalidMessage,
  isUserFacingError,
  UserFacingError,
  userMessageOf,
} from './ipc';

describe('UserFacingError', () => {
  it('is recognized, also through a subclass', () => {
    class LockedError extends UserFacingError {}
    expect(isUserFacingError(new UserFacingError('Unlock the vault'))).toBe(true);
    expect(isUserFacingError(new LockedError('Unlock the vault'))).toBe(true);
    expect(isUserFacingError(new Error('ENOENT'))).toBe(false);
    expect(isUserFacingError('Unlock the vault')).toBe(false);
  });
});

describe('userMessageOf', () => {
  it('drops the prefix Electron adds to invoke errors', () => {
    const error = new Error(
      "Error invoking remote method 'ssh:connect': Error: This SSH profile no longer exists",
    );
    expect(userMessageOf(error)).toBe('This SSH profile no longer exists');
  });

  it('keeps a message that has no prefix', () => {
    expect(userMessageOf(new Error('Enter a name'))).toBe('Enter a name');
  });

  it('returns null for the fixed messages and empty errors', () => {
    expect(userMessageOf(new Error(ipcFailureMessage('ssh:connect')))).toBeNull();
    expect(
      userMessageOf(
        new Error(`Error invoking remote method 'x:y': Error: ${ipcInvalidMessage('x:y')}`),
      ),
    ).toBeNull();
    expect(userMessageOf(undefined)).toBeNull();
  });
});
