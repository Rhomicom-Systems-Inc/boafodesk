import { readFileSync } from 'node:fs';
import tls, { type DetailedPeerCertificate, type PeerCertificate } from 'node:tls';
import type { TlsCertificate, TlsResult } from '@boafodesk/contracts';
import { cleanText } from '../../shared/text';
import type { ResolvedTarget } from './resolve';
import { ToolError } from './resolve';

/** The handshake must finish within this long. */
export const TLS_TIMEOUT_MS = 10_000;
/** Most certificates read from a chain. */
const MAX_CHAIN = 10;
/** Most alternative names kept per certificate. */
const MAX_ALT_NAMES = 100;
const DAY_MS = 86_400_000;

/**
 * Roots the TLS page trusts: Node's bundled list plus the OS store. On macOS
 * the OS store as Node reads it holds only certificates with user trust
 * settings, not the built-in roots (checked on Electron 45), so the bundled
 * list supplies public roots and the OS store adds local and company ones.
 */
export function defaultTrustStore(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = new Set<string>(tls.rootCertificates);
  try {
    for (const pem of tls.getCACertificates('system')) roots.add(pem);
  } catch (error) {
    console.error(
      'scan-host: could not read the OS trust store:',
      error instanceof Error ? error.message : error,
    );
  }
  // End-to-end tests add their own test root. Never read outside a test run.
  const testRoot = env['BOAFODESK_E2E'] === '1' ? env['BOAFODESK_E2E_TLS_CA'] : undefined;
  if (testRoot) roots.add(readFileSync(testRoot, 'utf8'));
  return [...roots];
}

/** "CN=example.com, O=Example" from the parsed subject or issuer. */
function nameText(name: Record<string, unknown> | undefined): string {
  if (!name) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(name)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) parts.push(`${key}=${String(item)}`);
  }
  return cleanText(parts.join(', '), 1024) ?? '';
}

function isoDate(text: string): string {
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? (cleanText(text, 40) ?? '') : date.toISOString();
}

function describe(cert: PeerCertificate): TlsCertificate {
  const altNames = (cert.subjectaltname ?? '')
    .split(', ')
    .map((name) => cleanText(name, 256))
    .filter((name): name is string => name !== null)
    .slice(0, MAX_ALT_NAMES);
  return {
    subject: nameText(cert.subject as unknown as Record<string, unknown>),
    issuer: nameText(cert.issuer as unknown as Record<string, unknown>),
    altNames,
    validFrom: isoDate(cert.valid_from),
    validTo: isoDate(cert.valid_to),
    serialNumber: cleanText(cert.serialNumber ?? '', 128) ?? '',
    fingerprint256: cleanText(cert.fingerprint256 ?? '', 128) ?? '',
  };
}

/** The leaf and its issuers, stopping at a self-issued root or MAX_CHAIN certificates. */
export function chainOf(leaf: DetailedPeerCertificate): PeerCertificate[] {
  const chain: PeerCertificate[] = [];
  let cert: DetailedPeerCertificate | undefined = leaf;
  while (cert && Object.keys(cert).length > 0 && chain.length < MAX_CHAIN) {
    chain.push(cert);
    const next: DetailedPeerCertificate | undefined = cert.issuerCertificate;
    if (!next || next === cert || next.fingerprint256 === cert.fingerprint256) break;
    cert = next;
  }
  return chain;
}

export interface TlsDeps {
  /** PEM roots to check the chain against. */
  readonly ca: () => readonly string[];
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

/**
 * Connects, reads the certificate chain and closes right after the
 * handshake; nothing is sent after it. The handshake runs with verification
 * off so an untrusted chain can still be shown, and is checked against `ca`.
 * The name check runs on its own, since Node skips it when the chain fails.
 */
export function inspectTls(
  target: ResolvedTarget,
  port: number,
  serverName: string | null,
  signal: AbortSignal,
  deps: TlsDeps,
): Promise<TlsResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const now = deps.now ?? Date.now;
    const socket = tls.connect({
      host: target.address,
      port,
      // No SNI for an address unless the user gave a name.
      ...(serverName === null ? {} : { servername: serverName }),
      rejectUnauthorized: false,
      ca: [...deps.ca()],
      // The name is checked below, after the handshake, whatever the chain.
      checkServerIdentity: () => undefined,
    });
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      run();
    };
    const onAbort = (): void => finish(() => reject(signal.reason));
    const timer = setTimeout(
      () => finish(() => reject(new ToolError('The TLS handshake took too long.'))),
      deps.timeoutMs ?? TLS_TIMEOUT_MS,
    );
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('secureConnect', () => {
      const leaf = socket.getPeerCertificate(true);
      if (!leaf || Object.keys(leaf).length === 0) {
        finish(() => reject(new ToolError('The server sent no certificate.')));
        return;
      }
      const chain = chainOf(leaf);
      const name = serverName ?? target.address;
      const nameMatches = tls.checkServerIdentity(name, leaf) === undefined;
      const validTo = new Date(leaf.valid_to).getTime();
      const left = Number.isNaN(validTo) ? 0 : validTo - now();
      const rawError = socket.authorizationError;
      const trustError =
        socket.authorized || rawError === null || rawError === undefined
          ? null
          : (/^[A-Z0-9_]{1,64}$/.exec(String(rawError))?.[0] ?? 'UNTRUSTED');
      const cipher = socket.getCipher();
      const result: TlsResult = {
        serverName,
        protocol: cleanText(socket.getProtocol() ?? '', 32),
        cipher: cipher ? cleanText(cipher.name, 128) : null,
        chain: chain.map(describe),
        trusted: socket.authorized,
        trustError,
        nameMatches,
        daysToExpiry: Math.floor(left / DAY_MS),
        expired: left < 0,
      };
      finish(() => resolve(result));
    });
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          new ToolError(
            error.code === 'ECONNREFUSED'
              ? 'The connection was refused.'
              : `The TLS connection failed${error.code ? ` (${error.code.slice(0, 32)})` : ''}.`,
          ),
        ),
      ),
    );
  });
}
