/**
 * Content Security Policy of the hidden test page. The same text is in the
 * `<meta>` tag of speed-runner.html, which is what applies to the packaged app;
 * in dev, main also sends it as a header in place of the app's policy. A unit
 * test keeps the two in step.
 *
 * connect-src is broad because LibreSpeed servers can be any http or https
 * host. The session's request allow-list is what limits the hosts.
 */
export const RUNNER_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "connect-src 'self' https: wss: http:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');

/** Replaces any Content-Security-Policy response header with the test page's policy. */
export function withRunnerCspHeader(
  headers: Record<string, string[]> | undefined,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== 'content-security-policy') result[name] = value;
  }
  result['Content-Security-Policy'] = [RUNNER_CONTENT_SECURITY_POLICY];
  return result;
}
