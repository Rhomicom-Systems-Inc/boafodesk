import type { MainRegistry, SettingDefinition } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { remoteContentSetting } from '../preview/settings';
import { PreviewHost } from './preview-host';
import { registerViewerMain } from './register';

describe('registerViewerMain', () => {
  it('registers the remote content setting the preview tab saves', () => {
    const settings: SettingDefinition[] = [];
    const registry = {
      registerSetting: (setting: SettingDefinition) => settings.push(setting),
      service: () => ({}),
      handle: () => undefined,
      send: () => undefined,
    } as unknown as MainRegistry;

    registerViewerMain(registry, new PreviewHost(), '/pdfjs');

    expect(settings).toContain(remoteContentSetting);
  });
});
