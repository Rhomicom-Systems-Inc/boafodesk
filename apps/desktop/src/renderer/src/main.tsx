import '@vitejs/plugin-react/preamble';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '@kentedesk/ui';
import { App } from './App';
import { createAppI18n } from './i18n';
import { rendererModules } from './modules';
import { RendererRegistryImpl } from './registry';

const registry = new RendererRegistryImpl();
registry.registerAll(rendererModules);

const i18n = createAppI18n(registry);
document.documentElement.lang = i18n.resolvedLanguage ?? i18n.language;

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <I18nProvider i18n={i18n}>
      <App registry={registry} />
    </I18nProvider>
  </StrictMode>,
);
