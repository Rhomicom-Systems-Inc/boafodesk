import { useMemo } from 'react';
import { useTranslation } from '@boafodesk/ui';
import { Workbench, type Translate } from '@boafodesk/workspace/renderer';
import type { RendererRegistryImpl } from './registry';
import { UpdateNotice } from './UpdateNotice';

export interface AppProps {
  readonly registry: RendererRegistryImpl;
}

export function App({ registry }: AppProps) {
  const { t, i18n } = useTranslation();
  const translate = useMemo<Translate>(
    () => (namespace, key, values) => i18n.t(key, { ns: namespace, ...values }),
    [i18n],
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
      banner={<UpdateNotice />}
      heading={t('app.name')}
    />
  );
}
