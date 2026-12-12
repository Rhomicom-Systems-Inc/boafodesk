import { API_CERT_FAILURES_MAX, type ApiCertificate } from '@boafodesk/contracts';
import { z } from 'zod';
import { parseJson, readTextOrNull, SerialQueue, writeFileAtomic } from './files';

/**
 * The api-client session's certificate check (decision record 0026, item 2).
 * Chromium's own result stands (-3) unless the certificate failed and the
 * user trusted exactly that certificate, by SHA-256 fingerprint, for the
 * host name. The port is not part of the check because Electron does not
 * report it, so trust covers every port of the host.
 */

/** The parts of Electron's verify-proc request the check reads. */
export interface VerifyRequest {
  readonly hostname: string;
  readonly errorCode: number;
  readonly certificate: {
    readonly fingerprint: string;
    readonly subjectName: string;
    readonly issuerName: string;
    readonly validStart: number;
    readonly validExpiry: number;
  };
}

/** Accept the certificate. */
export const VERIFY_ACCEPT = 0;
/** Use Chromium's own verification result. */
export const VERIFY_DEFAULT = -3;

const fileSchema = z.object({
  version: z.literal(1),
  trusted: z.array(
    z.object({ hostname: z.string().max(255), fingerprint256: z.string().max(256) }),
  ),
});

/** Lower case, without the brackets of an IPv6 literal, so URL and Electron host names match. */
export const normalizeHost = (hostname: string): string =>
  hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');

export class CertTrust {
  private trusted: Map<string, string> | null = null;
  /** Last failing certificate per host, oldest first, at most API_CERT_FAILURES_MAX. */
  private readonly failures = new Map<string, ApiCertificate>();
  private readonly queue = new SerialQueue();

  constructor(private readonly file: string) {}

  /** The verify proc's answer. Records a failing certificate for the tab to show. */
  verify(request: VerifyRequest): number {
    if (request.errorCode === 0) return VERIFY_DEFAULT;
    const host = normalizeHost(request.hostname);
    const cert = request.certificate;
    this.failures.delete(host);
    this.failures.set(host, {
      subject: cert.subjectName.slice(0, 1024),
      issuer: cert.issuerName.slice(0, 1024),
      fingerprint256: cert.fingerprint.slice(0, 256),
      validStart: Math.trunc(cert.validStart),
      validExpiry: Math.trunc(cert.validExpiry),
    });
    while (this.failures.size > API_CERT_FAILURES_MAX) {
      const oldest = this.failures.keys().next().value;
      if (oldest === undefined) break;
      this.failures.delete(oldest);
    }
    return this.load().get(host) === cert.fingerprint ? VERIFY_ACCEPT : VERIFY_DEFAULT;
  }

  failure(hostname: string): ApiCertificate | null {
    return this.failures.get(normalizeHost(hostname)) ?? null;
  }

  /** Trusts the host's last failing certificate. False when there is none. */
  trust(hostname: string): Promise<boolean> {
    return this.queue.run(async () => {
      const host = normalizeHost(hostname);
      const failure = this.failures.get(host);
      if (!failure) return false;
      this.load().set(host, failure.fingerprint256);
      await this.save();
      return true;
    });
  }

  untrust(hostname: string): Promise<void> {
    return this.queue.run(async () => {
      if (this.load().delete(normalizeHost(hostname))) await this.save();
    });
  }

  list(): { hostname: string; fingerprint256: string }[] {
    return [...this.load()]
      .map(([hostname, fingerprint256]) => ({ hostname, fingerprint256 }))
      .sort((a, b) => a.hostname.localeCompare(b.hostname));
  }

  private load(): Map<string, string> {
    if (this.trusted) return this.trusted;
    const text = readTextOrNull(this.file);
    const parsed = text === null ? null : fileSchema.safeParse(parseJson(text));
    if (parsed && !parsed.success)
      console.error('apiclient: the trusted certificates file is damaged');
    this.trusted = new Map(
      (parsed?.success ? parsed.data.trusted : []).map((entry) => [
        normalizeHost(entry.hostname),
        entry.fingerprint256,
      ]),
    );
    return this.trusted;
  }

  private async save(): Promise<void> {
    const text = JSON.stringify({ version: 1, trusted: this.list() }, null, 2);
    await writeFileAtomic(this.file, text, 0o600);
  }
}
