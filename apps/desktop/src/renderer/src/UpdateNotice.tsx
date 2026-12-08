import { useEffect, useState, type ReactNode } from 'react';
import type { UpdateStatus } from '@boafodesk/contracts';
import { useTranslation } from '@boafodesk/ui';

let userAskedToCheck = false;
const askListeners = new Set<() => void>();

/**
 * Checks for updates on the user's request. Unlike background checks, a failure is shown
 * in the notice.
 */
export function requestUpdateCheck(): Promise<UpdateStatus> {
  userAskedToCheck = true;
  for (const listener of askListeners) listener();
  return window.boafodesk.invoke('updater:check');
}

const bannerStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '0.75rem',
  padding: '0.5rem 0.75rem',
  borderBottom: '1px solid var(--kd-chrome-border)',
  background: 'var(--kd-surface-alt-bg)',
  fontSize: '0.875rem',
} as const;

/** A small, non-modal banner that reports update status from main. */
export function UpdateNotice() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' });
  const [asked, setAsked] = useState(userAskedToCheck);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const onAsk = () => setAsked(true);
    askListeners.add(onAsk);
    let live = false;
    const unsubscribe = window.boafodesk.on('updater:status', (next) => {
      live = true;
      setActionError(null);
      setStatus(next);
    });
    // Main may have sent a status before this listener existed.
    window.boafodesk
      .invoke('updater:getStatus')
      .then((initial) => {
        if (!live) setStatus(initial);
      })
      .catch((e: unknown) => console.error('Cannot read update status:', e));
    return () => {
      askListeners.delete(onAsk);
      unsubscribe();
    };
  }, []);

  const run = (channel: 'updater:openDownload' | 'updater:install') => {
    setActionError(null);
    window.boafodesk
      .invoke(channel)
      .catch((e: unknown) => setActionError(e instanceof Error ? e.message : String(e)));
  };

  let content: ReactNode = null;
  if (status.state === 'available') {
    content = (
      <>
        <span>{t('updater.available', { version: status.version })}</span>
        {status.downloadUrl && (
          <button type="button" onClick={() => run('updater:openDownload')}>
            {t('updater.download')}
          </button>
        )}
      </>
    );
  } else if (status.state === 'ready') {
    content = (
      <>
        <span>{t('updater.ready', { version: status.version })}</span>
        <button type="button" onClick={() => run('updater:install')}>
          {t('updater.restart')}
        </button>
      </>
    );
  } else if (status.state === 'error' && asked) {
    content = <span>{t('updater.error', { message: status.message })}</span>;
  }

  return (
    <div role="status" aria-live="polite" data-testid="update-notice" data-state={status.state}>
      {content && (
        <div style={bannerStyle}>
          {content}
          {actionError && <span>{actionError}</span>}
        </div>
      )}
    </div>
  );
}
