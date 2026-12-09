import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type Command,
  type BoafodeskApi,
  type VaultStatus,
} from '@boafodesk/contracts';
import { STATUS_ITEM_ID, vaultCommands, VaultStatusTracker } from './commands';
import type { PasswordDialogOptions, PasswordValidationError } from './password-dialog';

const locked: VaultStatus = {
  backend: 'vault',
  osAvailable: true,
  vaultExists: true,
  locked: true,
};
const unlocked: VaultStatus = { ...locked, locked: false };
const osOnly: VaultStatus = { backend: 'os', osAvailable: true, vaultExists: false, locked: false };

function setup(initial: VaultStatus, responses: Record<string, unknown> = {}) {
  const calls: { channel: string; request: unknown }[] = [];
  let changed: ((status: VaultStatus) => void) | null = null;
  const api = {
    invoke: vi.fn(async (channel: string, request?: unknown) => {
      calls.push({ channel, request });
      return channel === 'vault:status' ? initial : responses[channel];
    }),
    on: vi.fn((_channel: string, listener: (status: VaultStatus) => void) => {
      changed = listener;
      return () => undefined;
    }),
  } as unknown as BoafodeskApi;
  const statusItems = new Map<string, string | null>();
  const messages: (string | null)[] = [];
  const services = unavailableWorkbenchServices({
    setStatusItem: (id, text) => statusItems.set(id, text),
    showStatus: (message) => messages.push(message),
    translate: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  });
  const tracker = new VaultStatusTracker(() => api);
  let dialogValues: Record<string, string> = {};
  const dialogs: PasswordDialogOptions[] = [];
  const results: (string | null)[] = [];
  const rawErrors: (PasswordValidationError | null)[] = [];
  const unwrap = (err: PasswordValidationError | null): string | null =>
    typeof err === 'string' ? err : (err?.message ?? null);
  const showDialog = async (options: PasswordDialogOptions) => {
    dialogs.push(options);
    const invalid = options.validate?.(dialogValues) ?? null;
    if (invalid !== null) {
      rawErrors.push(invalid);
      results.push(unwrap(invalid));
      return false;
    }
    const failure = await options.submit(dialogValues);
    rawErrors.push(failure);
    results.push(unwrap(failure));
    return failure === null;
  };
  const commands = new Map<string, Command>(
    vaultCommands(() => api, tracker, showDialog).map((c) => [c.id, c]),
  );
  return {
    calls,
    services,
    statusItems,
    messages,
    tracker,
    commands,
    dialogs,
    results,
    rawErrors,
    emit: (status: VaultStatus) => changed?.(status),
    setValues: (values: Record<string, string>) => (dialogValues = values),
  };
}

function command(commands: Map<string, Command>, id: string): Command {
  const found = commands.get(id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

describe('vault commands', () => {
  it('registers six commands with translated titles', () => {
    const { commands } = setup(osOnly);
    expect([...commands.keys()]).toEqual([
      'vault.create',
      'vault.unlock',
      'vault.lock',
      'vault.changePassword',
      'vault.export',
      'vault.import',
    ]);
    for (const c of commands.values()) expect(c.titleKey.startsWith('vault:')).toBe(true);
  });

  it('shows only the commands that apply to the status', async () => {
    const { commands, services, tracker } = setup(locked);
    await tracker.refresh();
    const enabled = [...commands.values()]
      .filter((c) => c.enabled?.(services) ?? true)
      .map((c) => c.id);
    expect(enabled).toEqual(['vault.unlock', 'vault.changePassword']);
  });

  it('shows a status item while locked and follows vault:changed', async () => {
    const { commands, services, statusItems, tracker, emit } = setup(locked);
    tracker.start();
    await vi.waitFor(() => expect(tracker.status).toEqual(locked));
    command(commands, 'vault.lock').enabled?.(services);
    expect(statusItems.get(STATUS_ITEM_ID)).toBe('vault:statusLocked');
    emit(unlocked);
    expect(statusItems.get(STATUS_ITEM_ID)).toBeNull();
  });

  it('shows the locked item once attached, before any command runs', async () => {
    const { services, statusItems, tracker } = setup(locked);
    tracker.attach(services);
    tracker.start();
    await vi.waitFor(() => expect(statusItems.get(STATUS_ITEM_ID)).toBe('vault:statusLocked'));
  });

  it('checks the new password locally before asking main and reports per-field errors', async () => {
    const { commands, services, calls, results, rawErrors, setValues } = setup(osOnly);
    setValues({ password: 'short', confirm: 'short' });
    await command(commands, 'vault.create').run(services);
    expect(results).toEqual(['vault:tooShort {"count":8}']);
    expect(rawErrors[0]).toEqual({ message: 'vault:tooShort {"count":8}', fields: ['password'] });
    setValues({ password: 'long enough', confirm: 'different' });
    await command(commands, 'vault.create').run(services);
    expect(results[1]).toBe('vault:mismatch');
    expect(rawErrors[1]).toEqual({ message: 'vault:mismatch', fields: ['password', 'confirm'] });
    expect(calls.map((c) => c.channel)).toEqual(['vault:status']);
  });

  it('targets only the failing field in changePassword and export', async () => {
    const { commands, services, rawErrors, setValues } = setup(unlocked, {
      'vault:changePassword': { ok: false },
    });
    setValues({ current: '', password: 'long enough', confirm: 'long enough' });
    await command(commands, 'vault.changePassword').run(services);
    expect(rawErrors[0]).toEqual({ message: 'vault:required', fields: ['current'] });

    setValues({ current: 'old', password: 'long enough', confirm: 'long enough' });
    await command(commands, 'vault.changePassword').run(services);
    expect(rawErrors[1]).toEqual({ message: 'vault:wrongPassword', fields: ['current'] });

    setValues({ passphrase: 'short', confirm: 'short' });
    await command(commands, 'vault.export').run(services);
    expect(rawErrors[2]).toEqual({ message: 'vault:tooShort {"count":8}', fields: ['passphrase'] });
  });

  it('creates a vault', async () => {
    const { commands, services, calls, messages, dialogs, setValues } = setup(osOnly, {
      'vault:create': unlocked,
    });
    setValues({ password: 'long enough', confirm: 'long enough' });
    await command(commands, 'vault.create').run(services);
    expect(dialogs[0]?.description).toBe('vault:createMoves');
    expect(calls.at(-1)).toEqual({
      channel: 'vault:create',
      request: { password: 'long enough' },
    });
    expect(messages).toEqual(['vault:created']);
  });

  it('keeps the unlock dialog open on a wrong password', async () => {
    const { commands, services, results, setValues } = setup(locked, {
      'vault:unlock': { ok: false, status: locked },
    });
    setValues({ password: 'nope' });
    await command(commands, 'vault.unlock').run(services);
    expect(results).toEqual(['vault:wrongPassword']);
  });

  it('reports a wrong import passphrase and a successful import', async () => {
    const wrong = setup(unlocked, { 'vault:import': { ok: false, imported: 0 } });
    wrong.setValues({ passphrase: 'x' });
    await command(wrong.commands, 'vault.import').run(wrong.services);
    expect(wrong.results).toEqual(['vault:wrongPassphrase']);

    const right = setup(unlocked, { 'vault:import': { ok: true, imported: 3 } });
    right.setValues({ passphrase: 'x' });
    await command(right.commands, 'vault.import').run(right.services);
    expect(right.messages).toEqual(['vault:imported {"count":3}']);
  });

  it('exports and names the file', async () => {
    const { commands, services, messages, setValues } = setup(unlocked, {
      'vault:export': { path: '/tmp/out.kdsecrets' },
    });
    setValues({ passphrase: 'long enough', confirm: 'long enough' });
    await command(commands, 'vault.export').run(services);
    expect(messages).toEqual(['vault:exported {"path":"/tmp/out.kdsecrets"}']);
  });
});
