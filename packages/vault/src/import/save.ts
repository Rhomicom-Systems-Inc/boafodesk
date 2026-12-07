import { ZodError } from 'zod';
import {
  sshProfileSchema,
  transferSiteSchema,
  type ImportResult,
  type SshProfile,
  type SshProfileWriter,
  type TransferSite,
  type TransferSiteWriter,
} from '@kentedesk/contracts';
import type { ImportEntry, ParseResult, SkippedEntry } from './common';

export interface SaveDeps {
  sshProfiles: SshProfileWriter;
  transferSites: TransferSiteWriter;
  newId(): string;
}

const VAULT_NOTE =
  'Passwords were not saved because the vault is locked or unavailable. Unlock it and import again.';

function sshKey(host: string, portNumber: number, username: string | undefined): string {
  return `ssh|${host.toLowerCase()}|${portNumber}|${username ?? ''}`;
}

function ftpKey(host: string, portNumber: number, username: string | undefined): string {
  return `ftp|${host.toLowerCase()}|${portNumber}|${username ?? ''}`;
}

/** The port a saved site really uses: an absent port means 21, or 990 for implicit TLS. */
function sitePort(site: TransferSite): number {
  return site.port ?? (site.security === 'implicit' ? 990 : 21);
}

function buildProfile(entry: ImportEntry, id: string): SshProfile {
  return sshProfileSchema.parse({
    id,
    name: entry.name,
    folder: entry.folder,
    host: entry.host,
    port: entry.port,
    username: entry.username,
    identityFile: entry.identityFile,
    useAgent: true,
    jumpHosts: entry.jumpHost ? [entry.jumpHost] : [],
    forwards: [],
    keepAliveInterval: 30,
  });
}

function buildSite(entry: ImportEntry, id: string): TransferSite {
  return transferSiteSchema.parse({
    id,
    name: entry.name,
    folder: entry.folder,
    host: entry.host,
    port: entry.port,
    security: entry.security ?? 'explicit',
    username: entry.username,
  });
}

/** Names the fields that failed, never their values, because a value may be a password. */
function invalidReason(error: ZodError): string {
  const fields = [...new Set(error.issues.map((issue) => issue.path.map(String).join('.')))];
  return `These values are not valid: ${fields.join(', ')}.`;
}

/**
 * Saves parsed entries through the profile and site writers. Skips an entry
 * that matches a saved one, or an earlier one in the same import, on kind,
 * host, port and user name.
 */
export async function saveEntries(deps: SaveDeps, parsed: ParseResult): Promise<ImportResult> {
  const known = new Set<string>();
  for (const profile of await deps.sshProfiles.list()) {
    known.add(sshKey(profile.host, profile.port, profile.username));
  }
  for (const site of await deps.transferSites.list()) {
    known.add(ftpKey(site.host, sitePort(site), site.username));
  }

  const skipped: SkippedEntry[] = [...parsed.skipped];
  let sshProfiles = 0;
  let transferSites = 0;
  let secrets = 0;
  let unsavedPasswords = 0;

  for (const entry of parsed.entries) {
    const key = (entry.kind === 'ssh' ? sshKey : ftpKey)(entry.host, entry.port, entry.username);
    if (known.has(key)) {
      skipped.push({ name: entry.name, reason: 'already exists' });
      continue;
    }
    try {
      const id = deps.newId();
      const password = entry.password === undefined ? {} : { password: entry.password };
      let secretsSaved: number;
      if (entry.kind === 'ssh') {
        ({ secretsSaved } = await deps.sshProfiles.add(buildProfile(entry, id), password));
        sshProfiles += 1;
      } else {
        ({ secretsSaved } = await deps.transferSites.add(buildSite(entry, id), password));
        transferSites += 1;
      }
      known.add(key);
      secrets += secretsSaved;
      if (entry.password !== undefined && secretsSaved === 0) unsavedPasswords += 1;
    } catch (error) {
      skipped.push({
        name: entry.name,
        reason:
          error instanceof ZodError
            ? invalidReason(error)
            : `The entry could not be saved: ${error instanceof Error ? error.message : 'unknown error'}`,
      });
    }
  }

  if (unsavedPasswords > 0) {
    skipped.push({
      name: unsavedPasswords === 1 ? '1 password' : `${unsavedPasswords} passwords`,
      reason: VAULT_NOTE,
    });
  }
  return { sshProfiles, transferSites, secrets, skipped };
}
