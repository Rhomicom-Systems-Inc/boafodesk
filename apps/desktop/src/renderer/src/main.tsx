import '@vitejs/plugin-react/preamble';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider, connectAppearance } from '@boafodesk/ui';
import { App } from './App';
import { createAppI18n } from './i18n';
import { rendererModules } from './modules';
import { RendererRegistryImpl } from './registry';

// Ask for the theme first, so the request runs while the modules register.
const appearance = connectAppearance(window.boafodesk);

const registry = new RendererRegistryImpl();
registry.registerAll(rendererModules);

const i18n = createAppI18n(registry);
document.documentElement.lang = i18n.resolvedLanguage ?? i18n.language;

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
// The first paint uses the window's theme. ready never rejects.
void appearance.ready.then(() => {
  createRoot(root).render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <App registry={registry} />
      </I18nProvider>
    </StrictMode>,
  );
});
