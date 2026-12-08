import type {
  Command,
  BoafodeskApi,
  QuickPickItem,
  SshProfile,
  SshTarget,
  WorkbenchServices,
} from '@boafodesk/contracts';
import {
  connectProfile,
  connectTarget,
  editProfile,
  hostAndPort,
  importOpenSshConfig,
} from './actions';
import { errorText, boafodesk } from './dom';
import { profileSummary } from './folder-tree';
import { formatHostTarget, parseQuickConnect } from './quick-connect';
import { SESSIONS_VIEW_ID } from './sessions-view';
import { SSH_KIND_ID } from './ssh-tab';
import { sshTabStateSchema } from './tab-state';

export type QuickConnectChoice =
  | { readonly type: 'target'; readonly target: Extract<SshTarget, { host: string }> }
  | { readonly type: 'profile'; readonly profile: SshProfile };

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * The quick connect list for what the user typed: first the typed target
 * ("user@host:port" or a name from ~/.ssh/config), then the profiles that match.
 */
export function quickConnectItems(
  query: string,
  profiles: readonly SshProfile[],
  t: Translate,
): QuickPickItem<QuickConnectChoice>[] {
  const items: QuickPickItem<QuickConnectChoice>[] = [];
  const target = parseQuickConnect(query);
  if (target) {
    items.push({
      label: t('ssh:quickConnectTo', { target: formatHostTarget(target) }),
      detail: t('ssh:quickConnectTypedDetail'),
      value: { type: 'target', target },
    });
  }
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
  const matches = profiles
    .filter((profile) => {
      const haystack =
        `${profile.name} ${profile.folder} ${profile.host} ${profile.username ?? ''}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  for (const profile of matches) {
    items.push({
      label: profile.name,
      detail: profile.folder
        ? `${profile.folder}  ${profileSummary(profile)}`
        : profileSummary(profile),
      value: { type: 'profile', profile },
    });
  }
  return items;
}

async function listProfiles(api: BoafodeskApi, services: WorkbenchServices): Promise<SshProfile[]> {
  try {
    return await api.invoke('ssh:profiles:list');
  } catch (error) {
    services.showStatus(services.translate('ssh:profilesFailed', { message: errorText(error) }));
    return [];
  }
}

async function forgetActiveHostKey(api: BoafodeskApi, services: WorkbenchServices): Promise<void> {
  const tab = services.activeTab();
  const parsed =
    tab?.kindId === SSH_KIND_ID ? sshTabStateSchema.safeParse(tab.instance?.serialize()) : null;
  if (!parsed?.success) {
    services.showStatus(services.translate('ssh:forgetNoTab'));
    return;
  }
  const profiles = 'profileId' in parsed.data.target ? await listProfiles(api, services) : [];
  const where = hostAndPort(parsed.data.target, profiles);
  if (!where) {
    services.showStatus(services.translate('ssh:forgetNoHost'));
    return;
  }
  const name = `${where.host}:${where.port}`;
  const { response } = await api.invoke('dialog:message', {
    type: 'warning',
    message: services.translate('ssh:forgetConfirm', { host: name }),
    detail: services.translate('ssh:forgetDetail'),
    buttons: [services.translate('ssh:forget'), services.translate('ssh:cancel')],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;
  try {
    const { removed } = await api.invoke('ssh:knownHosts:forget', where);
    services.showStatus(
      removed > 0
        ? services.translate('ssh:forgetDone', { host: name, count: removed })
        : services.translate('ssh:forgetNone', { host: name }),
    );
  } catch (error) {
    services.showStatus(services.translate('ssh:forgetFailed', { message: errorText(error) }));
  }
}

/** The SSH commands. `getApi` is a parameter so tests can pass a fake. */
export function createSshCommands(getApi: () => BoafodeskApi = boafodesk): Command[] {
  return [
    {
      id: 'ssh.quickConnect',
      titleKey: 'ssh:cmdQuickConnect',
      keybinding: 'CmdOrCtrl+Alt+K',
      async run(services) {
        const profiles = await listProfiles(getApi(), services);
        const choice = await services.showQuickPick<QuickConnectChoice>({
          placeholder: services.translate('ssh:quickConnectPlaceholder'),
          items: (query) => quickConnectItems(query, profiles, services.translate),
        });
        if (!choice) return;
        if (choice.type === 'profile') connectProfile(services, choice.profile);
        else connectTarget(services, choice.target);
      },
    },
    {
      id: 'ssh.newProfile',
      titleKey: 'ssh:cmdNewProfile',
      run: (services) => editProfile(services, null),
    },
    {
      id: 'ssh.importConfig',
      titleKey: 'ssh:cmdImportConfig',
      run: (services) => importOpenSshConfig(services, getApi()),
    },
    {
      id: 'ssh.showSessions',
      titleKey: 'ssh:cmdShowSessions',
      keybinding: 'CmdOrCtrl+Alt+S',
      run: (services) => services.showSidebarView(SESSIONS_VIEW_ID),
    },
    {
      id: 'ssh.forgetHostKey',
      titleKey: 'ssh:cmdForgetHostKey',
      enabled: (services) => services.activeTab()?.kindId === SSH_KIND_ID,
      run: (services) => forgetActiveHostKey(getApi(), services),
    },
  ];
}
