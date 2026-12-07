import { sshProfileSchema, type ForwardSpec, type SshProfile } from '@kentedesk/contracts';

export interface JumpDraft {
  host: string;
  port: string;
  username: string;
  profileId?: string;
}

/** What the profile form holds. Numbers are text until they are checked. */
export interface ProfileDraft {
  id: string;
  name: string;
  folder: string;
  host: string;
  port: string;
  username: string;
  identityFile: string;
  useAgent: boolean;
  jumpHosts: JumpDraft[];
  proxyCommand: string;
  forwards: ForwardSpec[];
  keepAliveInterval: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
}

export type DraftResult =
  | { readonly ok: true; readonly profile: SshProfile }
  /** Error keys are translation keys, keyed by field ("name", "jump.0.host", ...). */
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export function draftFromProfile(profile: SshProfile): ProfileDraft {
  return {
    id: profile.id,
    name: profile.name,
    folder: profile.folder,
    host: profile.host,
    port: String(profile.port),
    username: profile.username ?? '',
    identityFile: profile.identityFile ?? '',
    useAgent: profile.useAgent,
    jumpHosts: profile.jumpHosts.map((jump) => ({
      host: jump.host,
      port: String(jump.port),
      username: jump.username ?? '',
      ...(jump.profileId ? { profileId: jump.profileId } : {}),
    })),
    proxyCommand: profile.proxyCommand ?? '',
    forwards: [...profile.forwards],
    keepAliveInterval: String(profile.keepAliveInterval),
    hasPassword: profile.hasPassword,
    hasPassphrase: profile.hasPassphrase,
  };
}

export function emptyDraft(id: string): ProfileDraft {
  return draftFromProfile(sshProfileSchema.parse({ id, name: 'New session', host: 'example.com' }));
}

function integer(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

const HOST_PATTERN = /^[^\s/@[\]\\]+$/;

function checkHost(
  value: string,
  key: string,
  errors: Record<string, string>,
  errorKey: string,
): void {
  const host = value.trim();
  if (host === '') errors[key] = errorKey;
  else if (host.length > 255 || !HOST_PATTERN.test(host)) errors[key] = 'errHostInvalid';
}

/** Checks the form and builds the profile to save. */
export function validateProfileDraft(draft: ProfileDraft): DraftResult {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  if (name === '') errors['name'] = 'errNameRequired';
  else if (name.length > 255) errors['name'] = 'errTooLong';
  if (draft.folder.length > 1024) errors['folder'] = 'errTooLong';
  checkHost(draft.host, 'host', errors, 'errHostRequired');
  const port = integer(draft.port, 1, 65535);
  if (port === null) errors['port'] = 'errPort';
  if (draft.username.length > 255) errors['username'] = 'errTooLong';
  if (draft.identityFile.length > 4096) errors['identityFile'] = 'errTooLong';
  if (draft.proxyCommand.length > 4096) errors['proxyCommand'] = 'errTooLong';
  const keepAlive = integer(draft.keepAliveInterval, 0, 3600);
  if (keepAlive === null) errors['keepAliveInterval'] = 'errKeepAlive';
  if (draft.jumpHosts.length > 8) errors['jumpHosts'] = 'errTooManyJumps';
  if (draft.forwards.length > 64) errors['forwards'] = 'errTooManyForwards';

  const jumps = draft.jumpHosts.map((jump, index) => {
    checkHost(jump.host, `jump.${index}.host`, errors, 'errHostRequired');
    const jumpPort = integer(jump.port, 1, 65535);
    if (jumpPort === null) errors[`jump.${index}.port`] = 'errPort';
    if (jump.username.length > 255) errors[`jump.${index}.username`] = 'errTooLong';
    return {
      host: jump.host.trim(),
      port: jumpPort ?? 22,
      ...(jump.username.trim() !== '' ? { username: jump.username.trim() } : {}),
      ...(jump.profileId ? { profileId: jump.profileId } : {}),
    };
  });

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = sshProfileSchema.safeParse({
    id: draft.id,
    name,
    folder: draft.folder
      .split('/')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join('/'),
    host: draft.host.trim(),
    port: port ?? 22,
    ...(draft.username.trim() !== '' ? { username: draft.username.trim() } : {}),
    ...(draft.identityFile.trim() !== '' ? { identityFile: draft.identityFile.trim() } : {}),
    useAgent: draft.useAgent,
    jumpHosts: jumps,
    ...(draft.proxyCommand.trim() !== '' ? { proxyCommand: draft.proxyCommand.trim() } : {}),
    forwards: draft.forwards,
    keepAliveInterval: keepAlive ?? 30,
    hasPassword: draft.hasPassword,
    hasPassphrase: draft.hasPassphrase,
  });
  if (!parsed.success) return { ok: false, errors: { form: 'errInvalid' } };
  return { ok: true, profile: parsed.data };
}

/**
 * What to send for a secret field of ssh:profiles:save. A string saves it,
 * null deletes the saved one, undefined keeps it.
 */
export function secretChange(value: string, clear: boolean): string | null | undefined {
  if (clear) return null;
  return value === '' ? undefined : value;
}
