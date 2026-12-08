import { useEffect, useMemo, useState } from 'react';
import type { InvokeResponse } from '@boafodesk/contracts';
import { useTranslation } from '@boafodesk/ui';
import { Workbench, type Translate } from '@boafodesk/workspace/renderer';
import type { RendererRegistryImpl } from './registry';
import { UpdateNotice } from './UpdateNotice';

export interface AppProps {
  readonly registry: RendererRegistryImpl;
}

export function App({ registry }: AppProps) {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<InvokeResponse<'app:info'> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const translate = useMemo<Translate>(
    () => (namespace, key, values) => i18n.t(key, { ns: namespace, ...values }),
    [i18n],
  );

  useEffect(() => {
    window.boafodesk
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
          windowId: window.boafodesk.windowId,
        })}
    </span>
  );

  return (
    <Workbench
      kinds={registry.tabKinds}
      commands={registry.commands}
      fileHandlers={registry.fileHandlers}
      sidebarViews={registry.sidebarViews}
      settings={registry.settings}
      activations={registry.activations}
      translate={translate}
      status={status}
      banner={<UpdateNotice />}
      heading={t('app.name')}
    />
  );
}
