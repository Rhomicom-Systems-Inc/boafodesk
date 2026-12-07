import { useEffect, useState } from 'react';
import type { InvokeResponse } from '@kentedesk/contracts';
import { useTranslation } from '@kentedesk/ui';
import { UpdateNotice } from './UpdateNotice';

export function App() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<InvokeResponse<'app:info'> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.kentedesk
      .invoke('app:info')
      .then(setInfo)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <main>
      <UpdateNotice />
      <h1>{t('app.name')}</h1>
      {error && <p role="alert">{error}</p>}
      {info && (
        <p>
          {t('app.info', {
            version: info.version,
            platform: info.platform,
            arch: info.arch,
            windowId: window.kentedesk.windowId,
          })}
        </p>
      )}
    </main>
  );
}
