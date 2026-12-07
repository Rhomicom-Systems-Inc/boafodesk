import type { KentedeskApi, SshProfile, SshTarget, WorkbenchServices } from '@kentedesk/contracts';
import { errorText } from './dom';
import { formatHostTarget } from './quick-connect';
import { SSH_KIND_ID } from './ssh-tab';
import { PROFILE_KIND_ID } from './profile-editor';

/** Opens an SSH tab for a saved profile. */
export function connectProfile(services: WorkbenchServices, profile: SshProfile): void {
  services.openTab(
    SSH_KIND_ID,
    { target: { profileId: profile.id }, title: profile.name },
    { title: profile.name },
  );
}

/** Opens an SSH tab for a quick-connect target. */
export function connectTarget(services: WorkbenchServices, target: SshTarget): void {
  const title = 'host' in target ? formatHostTarget(target) : '';
  services.openTab(SSH_KIND_ID, { target, title }, title ? { title } : undefined);
}

export function editProfile(services: WorkbenchServices, profile: SshProfile | null): void {
  if (profile) {
    services.openTab(PROFILE_KIND_ID, { profileId: profile.id }, { title: profile.name });
  } else {
    services.openTab(PROFILE_KIND_ID);
  }
}

/** Imports hosts from the OpenSSH config and reports the result in the status bar. */
export async function importOpenSshConfig(
  services: WorkbenchServices,
  api: KentedeskApi,
): Promise<void> {
  try {
    const result = await api.invoke('ssh:config:import');
    services.showStatus(
      result.skipped.length > 0
        ? services.translate('ssh:importResultSkipped', {
            imported: result.imported,
            skipped: result.skipped.length,
          })
        : services.translate('ssh:importResult', { imported: result.imported }),
    );
  } catch (error) {
    services.showStatus(services.translate('ssh:importFailed', { message: errorText(error) }));
  }
}

/** Asks the user to confirm a deletion with a native dialog. */
export async function confirmDelete(
  api: KentedeskApi,
  services: WorkbenchServices,
  profile: SshProfile,
): Promise<boolean> {
  const { response } = await api.invoke('dialog:message', {
    type: 'warning',
    message: services.translate('ssh:deleteConfirm', { name: profile.name }),
    detail: services.translate('ssh:deleteDetail'),
    buttons: [services.translate('ssh:delete'), services.translate('ssh:cancel')],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0;
}

/** The host and port to forget for an SSH tab's target, or null if a profile target cannot be resolved. */
export function hostAndPort(
  target: SshTarget,
  profiles: readonly SshProfile[],
): { host: string; port: number } | null {
  if ('host' in target) return { host: target.host, port: target.port ?? 22 };
  const profile = profiles.find((candidate) => candidate.id === target.profileId);
  return profile ? { host: profile.host, port: profile.port } : null;
}
