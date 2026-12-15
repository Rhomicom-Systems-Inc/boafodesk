import { lookup as dnsLookup } from 'node:dns';
import type { AddressFamily } from '@boafodesk/contracts';
import { canonicalAddress } from '../../shared/ipv6';

/** How long a host name may take to resolve. dns.lookup cannot be cancelled, so it is raced. */
export const LOOKUP_TIMEOUT_MS = 5_000;

export interface ResolvedTarget {
  /** Canonical address text, safe to pass to an OS command. */
  readonly address: string;
  readonly family: 4 | 6;
}

/** dns.lookup with all addresses, as the OS resolver returns them. Faked in tests. */
export type Lookup = (name: string) => Promise<readonly { address: string; family: number }[]>;

export const osLookup: Lookup = (name) =>
  new Promise((resolve, reject) => {
    dnsLookup(name, { all: true, order: 'verbatim' }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });

/** A message the tab can show as is. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new ToolError('The name took too long to resolve.'));
    }, ms);
    const onAbort = (): void => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * The address a tool connects to. An address is only made canonical. A host
 * name goes to the OS resolver, and the first address of the chosen family
 * is used. What comes back is reformatted from its parsed value, so nothing
 * the resolver returns reaches a command line as is.
 */
export async function resolveTarget(
  target: string,
  family: AddressFamily,
  signal: AbortSignal,
  lookup: Lookup = osLookup,
  timeoutMs = LOOKUP_TIMEOUT_MS,
): Promise<ResolvedTarget> {
  const literal = canonicalAddress(target);
  if (literal) {
    if (family !== 'auto' && String(literal.family) !== family) {
      throw new ToolError(`The address is not IPv${family}.`);
    }
    return literal;
  }
  let answers: readonly { address: string; family: number }[];
  try {
    answers = await withTimeout(lookup(target), timeoutMs, signal);
  } catch (error) {
    if (signal.aborted || error instanceof ToolError) throw error;
    throw new ToolError('The name could not be resolved.');
  }
  for (const answer of answers) {
    const parsed = canonicalAddress(answer.address);
    if (parsed && (family === 'auto' || String(parsed.family) === family)) return parsed;
  }
  throw new ToolError(
    family === 'auto' ? 'The name could not be resolved.' : `The name has no IPv${family} address.`,
  );
}
