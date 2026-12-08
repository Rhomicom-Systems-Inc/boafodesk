import type { CertificateInfo, CertificateProblem } from '@boafodesk/contracts';
import { z } from 'zod';
import type { PeerCertificate } from '../engine/protocol';
import { readJsonOrNull, SerialQueue, writeFileAtomic } from './files';

const FILE_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  /** "host:port" to accepted SHA-256 fingerprints. */
  servers: z.record(z.string(), z.array(z.string())),
});

/** "host:port", with IPv6 addresses in brackets so the port stays readable. */
export function serverKey(host: string, port: number): string {
  const name = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${name.toLowerCase()}:${port}`;
}

const sameFingerprint = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** Problems with a certificate as the engine saw it, before looking at what the user accepted. */
export function certificateProblems(certificate: PeerCertificate): CertificateProblem[] {
  const problems: CertificateProblem[] = [];
  switch (certificate.authorizationError) {
    case null:
      break;
    case 'CERT_HAS_EXPIRED':
      problems.push('expired');
      break;
    case 'CERT_NOT_YET_VALID':
      problems.push('not-yet-valid');
      break;
    default:
      problems.push('untrusted');
  }
  if (certificate.hostnameError !== null) problems.push('hostname-mismatch');
  return problems;
}

export type CertificateDecision =
  { readonly kind: 'accept' } | { readonly kind: 'ask'; readonly info: CertificateInfo };

/**
 * What to do with a server certificate. A certificate without problems, or
 * one the user accepted before for this server, is accepted silently. Any
 * other certificate needs the user's answer; if the user accepted a different
 * one for this server before, the question says it changed.
 */
export function decideCertificate(
  server: string,
  certificate: PeerCertificate,
  trusted: readonly string[],
): CertificateDecision {
  const problems = certificateProblems(certificate);
  if (problems.length === 0) return { kind: 'accept' };
  if (trusted.some((known) => sameFingerprint(known, certificate.fingerprint))) {
    return { kind: 'accept' };
  }
  const knownFingerprint = trusted.at(-1) ?? null;
  if (knownFingerprint !== null) problems.push('changed');
  return {
    kind: 'ask',
    info: {
      server,
      fingerprint: certificate.fingerprint,
      subject: certificate.subject,
      issuer: certificate.issuer,
      validFrom: certificate.validFrom,
      validTo: certificate.validTo,
      problems,
      knownFingerprint,
    },
  };
}

/**
 * Certificates the user accepted, by fingerprint per server, in
 * <userData>/ftp-certificates.json. A file this version cannot read is an
 * error, so it is never overwritten.
 */
export class CertificateStore {
  private servers: Record<string, string[]> | null = null;
  private readonly queue = new SerialQueue();

  constructor(private readonly file: string) {}

  private load(): Record<string, string[]> {
    if (this.servers) return this.servers;
    const raw = readJsonOrNull(this.file);
    if (raw === null) {
      this.servers = {};
      return this.servers;
    }
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`${this.file} is not a certificates file this version can read`);
    }
    this.servers = parsed.data.servers;
    return this.servers;
  }

  private async persist(servers: Record<string, string[]>): Promise<void> {
    const text = JSON.stringify({ version: FILE_VERSION, servers }, null, 2) + '\n';
    await writeFileAtomic(this.file, text);
    this.servers = servers;
  }

  trusted(server: string): Promise<string[]> {
    return this.queue.run(async () => [...(this.load()[server] ?? [])]);
  }

  /**
   * Remembers an accepted certificate. It replaces what was accepted for the
   * server before, so a replaced certificate is not trusted again silently.
   */
  accept(server: string, fingerprint: string): Promise<void> {
    return this.queue.run(async () => {
      const servers = { ...this.load(), [server]: [fingerprint.toUpperCase()] };
      await this.persist(servers);
    });
  }

  /** Forgets every certificate accepted for a server. Returns how many were removed. */
  forget(server: string): Promise<number> {
    return this.queue.run(async () => {
      const current = this.load();
      const removed = current[server]?.length ?? 0;
      if (removed === 0) return 0;
      const servers = { ...current };
      delete servers[server];
      await this.persist(servers);
      return removed;
    });
  }
}
