import { useEffect, useMemo, useState } from 'react';
import type { InvokeResponse } from '@kentedesk/contracts';
import { useTranslation } from '@kentedesk/ui';
import { Workbench, createTranslator } from '@kentedesk/workspace/renderer';
import { registry } from './main';
import { UpdateNotice } from './UpdateNotice';

export function App() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<InvokeResponse<'app:info'> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const translate = useMemo(
    () => createTranslator(registry.translations, navigator.language.split('-')[0] ?? 'en'),
    [],
  );

  useEffect(() => {
    window.kentedesk
      .invoke('app:info')
      .then(setInfo)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const status = (
    <span className="kd-app-info">
      {error && <span role="alert">{error}</span>}
      {info &&
        t('app.info', {
          version: info.version,
          platform: info.platform,
          arch: info.arch,
          windowId: window.kentedesk.windowId,
        })}
    </span>
  );

  return (
    <>
      <UpdateNotice />
      <Workbench kinds={registry.tabKinds} translate={translate} status={status} />
    </>
  );
}
