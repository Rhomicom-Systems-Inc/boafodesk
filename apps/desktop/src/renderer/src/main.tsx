import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { rendererModules } from './modules';
import { RendererRegistryImpl } from './registry';

export const registry = new RendererRegistryImpl();
registry.registerAll(rendererModules);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
