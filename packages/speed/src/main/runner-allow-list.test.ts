import { describe, expect, it } from 'vitest';
import { isRunnerUrlAllowed, type RunnerNetworkRule } from './runner-allow-list';

const page = 'kd-speed://runner/speed-runner.html';

function rule(overrides: Partial<RunnerNetworkRule>): RunnerNetworkRule {
  return { page, provider: 'cloudflare', ...overrides };
}

describe('isRunnerUrlAllowed', () => {
  it("allows the page's own files", () => {
    expect(isRunnerUrlAllowed(rule({}), 'kd-speed://runner/assets/speed-runner-abc.js')).toBe(true);
    expect(isRunnerUrlAllowed(rule({}), 'kd-speed://other/assets/x.js')).toBe(false);
    expect(isRunnerUrlAllowed(rule({}), 'file:///etc/passwd')).toBe(false);
  });

  it('allows the dev server over http and its reload socket', () => {
    const dev = rule({ page: 'http://localhost:5173/speed-runner.html' });
    expect(isRunnerUrlAllowed(dev, 'http://localhost:5173/@vite/client')).toBe(true);
    expect(isRunnerUrlAllowed(dev, 'ws://localhost:5173/')).toBe(true);
    expect(isRunnerUrlAllowed(dev, 'http://localhost:5174/x.js')).toBe(false);
    expect(isRunnerUrlAllowed(dev, 'https://localhost:5173/x.js')).toBe(false);
  });

  it('allows only speed.cloudflare.com over https for Cloudflare', () => {
    const cf = rule({ provider: 'cloudflare' });
    expect(isRunnerUrlAllowed(cf, 'https://speed.cloudflare.com/__down?bytes=100')).toBe(true);
    expect(isRunnerUrlAllowed(cf, 'https://speed.cloudflare.com/__up')).toBe(true);
    expect(isRunnerUrlAllowed(cf, 'http://speed.cloudflare.com/__down')).toBe(false);
    expect(isRunnerUrlAllowed(cf, 'https://speed.cloudflare.com/__results')).toBe(true);
    expect(isRunnerUrlAllowed(cf, 'https://speed.cloudflare.com/cdn-cgi/trace')).toBe(true);
    expect(isRunnerUrlAllowed(cf, 'https://www.cloudflare.com/cdn-cgi/trace')).toBe(false);
    expect(isRunnerUrlAllowed(cf, 'https://turn.cloudflare.com/creds')).toBe(false);
    expect(isRunnerUrlAllowed(cf, 'https://speed.cloudflare.com.evil.test/')).toBe(false);
    expect(isRunnerUrlAllowed(cf, 'https://user@speed.cloudflare.com/')).toBe(false);
    expect(isRunnerUrlAllowed(cf, 'https://locate.measurementlab.net/v2/nearest/ndt/ndt7')).toBe(
      false,
    );
  });

  it("allows M-Lab's locate service and its servers", () => {
    const mlab = rule({ provider: 'mlab' });
    expect(isRunnerUrlAllowed(mlab, 'https://locate.measurementlab.net/v2/nearest/ndt/ndt7')).toBe(
      true,
    );
    expect(
      isRunnerUrlAllowed(
        mlab,
        'wss://ndt-mlab1-los01.mlab-oti.measurement-lab.org/ndt/v7/download',
      ),
    ).toBe(true);
    expect(
      isRunnerUrlAllowed(mlab, 'ws://ndt-mlab1-los01.measurement-lab.org/ndt/v7/download'),
    ).toBe(false);
    expect(isRunnerUrlAllowed(mlab, 'wss://measurement-lab.org.evil.test/')).toBe(false);
    expect(isRunnerUrlAllowed(mlab, 'wss://evilmeasurement-lab.org/')).toBe(false);
    expect(isRunnerUrlAllowed(mlab, 'https://speed.cloudflare.com/__down')).toBe(false);
  });

  it('allows only the origin of the configured LibreSpeed server', () => {
    const ls = rule({ provider: 'librespeed', libreSpeedUrl: 'http://192.168.1.10:8080/speed/' });
    expect(isRunnerUrlAllowed(ls, 'http://192.168.1.10:8080/speed/backend/empty.php?r=1')).toBe(
      true,
    );
    expect(isRunnerUrlAllowed(ls, 'http://192.168.1.10:8080/other')).toBe(true);
    expect(isRunnerUrlAllowed(ls, 'http://192.168.1.10/speed/backend/empty.php')).toBe(false);
    expect(isRunnerUrlAllowed(ls, 'https://192.168.1.10:8080/speed/')).toBe(false);
    expect(isRunnerUrlAllowed(ls, 'https://speed.cloudflare.com/__down')).toBe(false);
  });

  it('allows no LibreSpeed host without a valid URL', () => {
    expect(isRunnerUrlAllowed(rule({ provider: 'librespeed' }), 'http://example.test/')).toBe(
      false,
    );
    const bad = rule({ provider: 'librespeed', libreSpeedUrl: 'ftp://example.test/' });
    expect(isRunnerUrlAllowed(bad, 'ftp://example.test/x')).toBe(false);
  });

  it('rejects URLs it cannot parse', () => {
    expect(isRunnerUrlAllowed(rule({}), 'not a url')).toBe(false);
    expect(isRunnerUrlAllowed(rule({ page: 'nonsense' }), 'kd-speed://runner/x')).toBe(false);
  });
});
