import { useEffect, useState, type ReactNode } from 'react';
import type { UpdateStatus } from '@boafodesk/contracts';
import { useTranslation } from '@boafodesk/ui';

/** What a check the user asked for has shown so far. */
export type ManualCheck =
  | { readonly state: 'checking' }
  | { readonly state: 'none' }
  | { readonly state: 'error'; readonly message: string }
  /** Main refused to check, e.g. in a build that never checks. */
  | { readonly state: 'refused'; readonly message: string };

type AskEvent =
  | { readonly kind: 'asked' }
  | { readonly kind: 'result'; readonly status: UpdateStatus }
  | { readonly kind: 'refused'; readonly message: string };

const askListeners = new Set<(event: AskEvent) => void>();

function emitAsk(event: AskEvent): void {
  for (const listener of askListeners) listener(event);
}

/**
 * Checks for updates on the user's request. Unlike background checks, its
 * progress, "up to date" and failures are shown in the notice.
 */
export function requestUpdateCheck(): Promise<void> {
  emitAsk({ kind: 'asked' });
  return window.boafodesk.invoke('updater:check').then(
    (status) => emitAsk({ kind: 'result', status }),
    (error: unknown) =>
      emitAsk({ kind: 'refused', message: error instanceof Error ? error.message : String(error) }),
  );
}

/**
 * The manual check banner after main reports `next`. It ends at a result:
 * "up to date" and errors stay until dismissed, and a new version hands over
 * to the regular banner. Background checks change nothing when no check
 * was asked for.
 */
export function followManualCheck(
  manual: ManualCheck | null,
  next: UpdateStatus,
): ManualCheck | null {
  if (manual?.state !== 'checking') return manual;
  switch (next.state) {
    case 'idle':
    case 'checking':
      return manual;
    case 'none':
      return { state: 'none' };
    case 'error':
      return { state: 'error', message: next.message };
    default:
      return null;
  }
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
  const [manual, setManual] = useState<ManualCheck | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const onAsk = (event: AskEvent) => {
      if (event.kind === 'asked') setManual({ state: 'checking' });
      else if (event.kind === 'result') setManual((m) => followManualCheck(m, event.status));
      else setManual({ state: 'refused', message: event.message });
    };
    askListeners.add(onAsk);
    let live = false;
    const unsubscribe = window.boafodesk.on('updater:status', (next) => {
      live = true;
      setActionError(null);
      setStatus(next);
      setManual((m) => followManualCheck(m, next));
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

  const dismiss = (
    <button type="button" onClick={() => setManual(null)}>
      {t('updater.dismiss')}
    </button>
  );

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
  } else if (manual?.state === 'checking') {
    content = <span>{t('updater.checking')}</span>;
  } else if (manual?.state === 'none') {
    content = (
      <>
        <span>{t('updater.upToDate')}</span>
        {dismiss}
      </>
    );
  } else if (manual?.state === 'error') {
    content = (
      <>
        <span>{t('updater.error', { message: manual.message })}</span>
        {dismiss}
      </>
    );
  } else if (manual?.state === 'refused') {
    content = (
      <>
        <span>{manual.message}</span>
        {dismiss}
      </>
    );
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
