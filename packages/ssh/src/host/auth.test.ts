import { describe, expect, it } from 'vitest';
import { HopAuthenticator, type AuthDeps } from './auth';
import type { HopPlan, Question } from './protocol';

const hop: HopPlan = {
  label: 'me@box:22',
  host: 'box',
  port: 22,
  username: 'me',
  identityFiles: [],
  canSave: false,
};

function authenticator(plan: HopPlan) {
  const questions: Question[] = [];
  const deps: AuthDeps = {
    ask: (question) => {
      questions.push(question);
      return Promise.resolve({
        requestId: `r${questions.length}`,
        reply: { kind: 'secret', value: 'typed', save: false },
      });
    },
    secretOk: () => undefined,
    readFile: () => Promise.reject(new Error('no files')),
    notice: () => undefined,
    hostKeyChecked: () => true,
  };
  const auth = new HopAuthenticator(plan, deps);
  const next = () =>
    new Promise<unknown>((resolve) => {
      auth.handler(['password'], false, resolve as never);
    });
  return { questions, next };
}

describe('HopAuthenticator password prompts', () => {
  it('marks every prompt after the first as a retry', async () => {
    const { questions, next } = authenticator(hop);
    await next(); // none
    await next();
    await next();
    expect(questions).toEqual([
      { kind: 'password', retry: false },
      { kind: 'password', retry: true },
    ]);
  });

  it('marks the first prompt as a retry when the saved password was refused', async () => {
    const { questions, next } = authenticator({ ...hop, password: 'saved' });
    await next(); // none
    await expect(next()).resolves.toMatchObject({ type: 'password', password: 'saved' });
    await next();
    expect(questions).toEqual([{ kind: 'password', retry: true }]);
  });
});
