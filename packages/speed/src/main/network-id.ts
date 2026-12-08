import { createHash } from 'node:crypto';
import type { NetworkKind } from '@boafodesk/contracts';
import { UNKNOWN_NETWORK_ID } from './store';

/**
 * Hex SHA-256 of the install salt, the interface kind and the gateway MAC
 * (decision 0012 item 4). The salt keeps the id from matching the same
 * router on another machine. "unknown" when there is no gateway MAC.
 */
export function networkId(salt: string, kind: NetworkKind, gatewayMac: string | null): string {
  if (!gatewayMac) return UNKNOWN_NETWORK_ID;
  return createHash('sha256').update(`${salt}\n${kind}\n${gatewayMac}`).digest('hex');
}
