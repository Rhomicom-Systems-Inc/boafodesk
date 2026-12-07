import { useEffect, useState, type ReactNode } from 'react';
import type { UpdateStatus } from '@kentedesk/contracts';

let userAskedToCheck = false;
const askListeners = new Set<() => void>();

/**
 * Checks for updates on the user's request. Unlike background checks, a failure is shown
 * in the notice.
 */
export function requestUpdateCheck(): Promise<UpdateStatus> {
  userAskedToCheck = true;
  for (const listener of askListeners) listener();
  return window.kentedesk.invoke('updater:check');
}

const bannerStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '0.75rem',
  padding: '0.5rem 0.75rem',
  borderBottom: '1px solid rgba(128, 128, 128, 0.4)',
  fontSize: '0.875rem',
} as const;

/** A small, non-modal banner that reports update status from main. */
export function UpdateNotice() {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' });
  const [asked, setAsked] = useState(userAskedToCheck);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const onAsk = () => setAsked(true);
    askListeners.add(onAsk);
    const unsubscribe = window.kentedesk.on('updater:status', (next) => {
      setActionError(null);
      setStatus(next);
    });
    return () => {
      askListeners.delete(onAsk);
      unsubscribe();
    };
  }, []);

  const run = (channel: 'updater:openDownload' | 'updater:install') => {
    setActionError(null);
    window.kentedesk
      .invoke(channel)
      .catch((e: unknown) => setActionError(e instanceof Error ? e.message : String(e)));
  };

  let content: ReactNode = null;
  if (status.state === 'available') {
    content = (
      <>
        <span>Version {status.version} is available.</span>
        {status.downloadUrl && (
          <button type="button" onClick={() => run('updater:openDownload')}>
            Download
          </button>
        )}
      </>
    );
  } else if (status.state === 'ready') {
    content = (
      <>
        <span>Version {status.version} is ready to install.</span>
        <button type="button" onClick={() => run('updater:install')}>
          Restart to update
        </button>
      </>
    );
  } else if (status.state === 'error' && asked) {
    content = <span>Could not check for updates: {status.message}</span>;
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
