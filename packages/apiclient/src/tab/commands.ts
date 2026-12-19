import {
  API_REQUEST_TAB_KIND,
  API_SPEC_TAB_KIND,
  type BoafodeskApi,
  type Command,
} from '@boafodesk/contracts';
import { boafodesk } from './dom';

/** The palette commands. `api` is a parameter so tests can pass a fake. */
export function createCommands(api: () => BoafodeskApi = boafodesk): Command[] {
  return [
    {
      id: 'apiclient.newRequest',
      titleKey: 'apiclient:newRequest',
      run(services) {
        services.focusTab(services.openTab(API_REQUEST_TAB_KIND));
      },
    },
    {
      id: 'apiclient.newSpec',
      titleKey: 'apiclient:newSpec',
      run(services) {
        services.focusTab(services.openTab(API_SPEC_TAB_KIND));
      },
    },
    {
      id: 'apiclient.openSpecFile',
      titleKey: 'apiclient:openSpecFile',
      run(services) {
        services.focusTab(services.openTab(API_SPEC_TAB_KIND, { start: 'file' }));
      },
    },
    {
      id: 'apiclient.openSpecUrl',
      titleKey: 'apiclient:openSpecUrl',
      run(services) {
        services.focusTab(services.openTab(API_SPEC_TAB_KIND, { start: 'url' }));
      },
    },
    {
      id: 'apiclient.openCollection',
      titleKey: 'apiclient:openCollection',
      async run(services) {
        const collection = await api().invoke('api:collections:open');
        if (collection === null) return;
        services.focusTab(
          services.openTab(API_REQUEST_TAB_KIND, {
            collection: { collectionId: collection.id },
          }),
        );
      },
    },
  ];
}
