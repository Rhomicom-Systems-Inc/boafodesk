import {
  checkServerIdentity,
  type PeerCertificate as NodePeerCertificate,
  type TLSSocket,
} from 'node:tls';
import type { PeerCertificate } from '../protocol';

/** Node reports a host name mismatch through authorizationError when the chain itself is fine. */
const HOSTNAME_CODE = 'ERR_TLS_CERT_ALTNAME_INVALID';

function formatName(name: NodePeerCertificate['subject'] | undefined): string {
  if (!name) return '';
  return Object.entries(name)
    .flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value]).map((item) => `${key}=${String(item)}`),
    )
    .join(', ');
}

/**
 * Describes the certificate of a TLS socket that was connected with
 * rejectUnauthorized false, so the user can decide whether to trust it.
 * Returns null when the server sent no certificate.
 */
export function describePeerCertificate(socket: TLSSocket, host: string): PeerCertificate | null {
  const cert = socket.getPeerCertificate();
  if (!cert || !cert.fingerprint256) return null;
  const nodeError = socket.authorizationError as unknown;
  const code =
    nodeError instanceof Error
      ? ((nodeError as NodeJS.ErrnoException).code ?? nodeError.message)
      : typeof nodeError === 'string'
        ? nodeError
        : null;
  const hostnameError = checkServerIdentity(host, cert)?.message ?? null;
  return {
    fingerprint: cert.fingerprint256,
    subject: formatName(cert.subject),
    issuer: formatName(cert.issuer),
    validFrom: cert.valid_from,
    validTo: cert.valid_to,
    // The host name is reported on its own below, so a mismatch alone is not a chain problem.
    authorizationError: code === HOSTNAME_CODE ? null : code,
    hostnameError,
  };
}
