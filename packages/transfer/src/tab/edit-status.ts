import type { BoafodeskApi, WorkbenchServices } from '@boafodesk/contracts';
import { remoteBaseName } from '../paths';
import { errorText, boafodesk } from './dom';

/**
 * Shows remote editing progress in the status bar and asks what to do when
 * the remote file changed since it was opened. Runs once per window.
 */
export function watchRemoteEdits(
  services: WorkbenchServices,
  api: BoafodeskApi = boafodesk(),
): () => void {
  const t = (key: string, values?: Record<string, string | number>): string =>
    services.translate(`transfer:${key}`, values);
  const asking = new Set<string>();

  const askConflict = async (editId: string, name: string, detail?: string): Promise<void> => {
    const { response } = await api.invoke('dialog:message', {
      type: 'warning',
      message: t('editConflictTitle', { name }),
      ...(detail !== undefined ? { detail } : {}),
      buttons: [t('overwrite'), t('keepRemote')],
      defaultId: 1,
      cancelId: 1,
    });
    await api.invoke('transfer:edit:resolve', {
      editId,
      action: response === 0 ? 'overwrite' : 'skip',
    });
  };

  return api.on('transfer:edit:status', (status) => {
    const name = remoteBaseName(status.remotePath);
    switch (status.state) {
      case 'uploading':
        services.showStatus(t('editUploading', { name }));
        break;
      case 'uploaded':
        services.showStatus(t('editUploaded', { name }));
        break;
      case 'error':
        services.showStatus(t('editFailed', { name, message: status.message ?? '' }));
        break;
      case 'conflict':
        services.showStatus(t('editConflict', { name }));
        if (asking.has(status.editId)) break;
        asking.add(status.editId);
        askConflict(status.editId, name, status.message)
          .catch((error: unknown) => {
            services.showStatus(t('editFailed', { name, message: errorText(error) }));
          })
          .finally(() => asking.delete(status.editId));
        break;
    }
  });
}
