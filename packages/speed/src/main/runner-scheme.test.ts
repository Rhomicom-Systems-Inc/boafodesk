import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNNER_CONTENT_SECURITY_POLICY, withRunnerCspHeader } from './runner-csp';
import { runnerAssetPath, runnerPageUrl } from './runner-scheme';

const root = resolve('/opt/Kentedesk/out/renderer');

describe('runnerAssetPath', () => {
  it('maps runner URLs to files inside the root', () => {
    expect(runnerAssetPath(root, 'kd-speed://runner/speed-runner.html')).toBe(
      join(root, 'speed-runner.html'),
    );
    expect(runnerAssetPath(root, 'kd-speed://runner/assets/a%20b.js?x=1')).toBe(
      join(root, 'assets', 'a b.js'),
    );
  });

  it('refuses paths outside the root and other URLs', () => {
    // The URL parser already removes dot segments, so these stay inside.
    expect(runnerAssetPath(root, 'kd-speed://runner/../secret.txt')).toBe(join(root, 'secret.txt'));
    expect(runnerAssetPath(root, 'kd-speed://runner/%2e%2e/%2e%2e/etc/passwd')).toBe(
      join(root, 'etc', 'passwd'),
    );
    expect(runnerAssetPath(root, 'kd-speed://runner/..%2fsecret')).toBeNull();
    expect(runnerAssetPath(root, 'kd-speed://runner/a%5c..%5c..%5cx')).toBeNull();
    expect(runnerAssetPath(root, 'kd-speed://runner/%00')).toBeNull();
    expect(runnerAssetPath(root, 'kd-speed://runner/%E0%A4%A')).toBeNull();
    expect(runnerAssetPath(root, 'kd-speed://other/speed-runner.html')).toBeNull();
    expect(runnerAssetPath(root, 'file:///opt/Kentedesk/out/renderer/index.html')).toBeNull();
    expect(runnerAssetPath(root, 'kd-speed://runner/')).toBeNull();
  });

  it('builds the page URL', () => {
    expect(runnerPageUrl('speed-runner.html')).toBe('kd-speed://runner/speed-runner.html');
  });
});

describe('runner Content Security Policy', () => {
  it('matches the meta tag of speed-runner.html', () => {
    const html = readFileSync(
      resolve(__dirname, '../../../../apps/desktop/src/renderer/speed-runner.html'),
      'utf8',
    );
    const match = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    expect(match?.[1]).toBe(RUNNER_CONTENT_SECURITY_POLICY);
  });

  it('replaces any policy header', () => {
    expect(
      withRunnerCspHeader({ 'content-security-policy': ["default-src 'self'"], 'X-A': ['1'] }),
    ).toEqual({ 'X-A': ['1'], 'Content-Security-Policy': [RUNNER_CONTENT_SECURITY_POLICY] });
  });
});
