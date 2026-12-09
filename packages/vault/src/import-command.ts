import type {
  Command,
  ImportResult,
  ImportSource,
  BoafodeskApi,
  QuickPickItem,
} from '@boafodesk/contracts';

/** Skipped entries listed in the result dialog. The rest are counted. */
export const MAX_LISTED_SKIPS = 15;
const MAX_LINE_LENGTH = 200;

const SOURCES: readonly { source: ImportSource; name: string; choose: string }[] = [
  { source: 'filezilla', name: 'FileZilla', choose: 'vault:importChooseFileZilla' },
  { source: 'putty', name: 'PuTTY', choose: 'vault:importChoosePutty' },
  { source: 'mobaxterm', name: 'MobaXterm', choose: 'vault:importChooseMobaXterm' },
  { source: 'tabby', name: 'Tabby', choose: 'vault:importChooseTabby' },
];

interface Choice {
  source: ImportSource;
  file: 'default' | 'pick';
}

function clip(text: string): string {
  return text.length > MAX_LINE_LENGTH ? `${text.slice(0, MAX_LINE_LENGTH)}...` : text;
}

/** The skipped list for the result dialog, cut to MAX_LISTED_SKIPS lines. */
export function skippedDetail(
  result: ImportResult,
  t: (key: string, values?: Record<string, string | number>) => string,
): string | undefined {
  if (result.skipped.length === 0) return undefined;
  const lines = [t('vault:importSkippedHeading', { count: result.skipped.length })];
  for (const item of result.skipped.slice(0, MAX_LISTED_SKIPS)) {
    lines.push(clip(`${item.name}: ${item.reason}`));
  }
  const more = result.skipped.length - MAX_LISTED_SKIPS;
  if (more > 0) lines.push(t('vault:importSkippedMore', { count: more }));
  return lines.join('\n');
}

/** "Import sessions from another app..." */
export function importSessionsCommand(api: () => BoafodeskApi): Command {
  return {
    id: 'vault.importSessions',
    titleKey: 'vault:importSessions',
    async run(services) {
      const t = (key: string, values?: Record<string, string | number>) =>
        services.translate(key, values);
      const message = (type: 'info' | 'error', text: string, detail?: string) =>
        api().invoke('dialog:message', {
          type,
          message: text,
          ...(detail !== undefined && { detail }),
          buttons: [t('vault:importOk')],
        });

      let result: ImportResult | null;
      try {
        const detected = await api().invoke('import:detect');
        const items: QuickPickItem<Choice>[] = [
          ...detected.map((found) => ({
            label: t('vault:importDetected', {
              name: SOURCES.find((s) => s.source === found.source)?.name ?? found.source,
              count: found.entries,
            }),
            detail: found.location,
            value: { source: found.source, file: 'default' } as Choice,
          })),
          ...SOURCES.map((s) => ({
            label: t(s.choose),
            value: { source: s.source, file: 'pick' } as Choice,
          })),
        ];
        const choice = await services.showQuickPick<Choice>({
          placeholder: t('vault:importPlaceholder'),
          items: (query) => {
            const needle = query.trim().toLowerCase();
            return items.filter(
              (item) =>
                item.label.toLowerCase().includes(needle) ||
                (item.detail?.toLowerCase().includes(needle) ?? false),
            );
          },
        });
        if (choice === null) return;
        result = await api().invoke('import:run', choice);
      } catch (error) {
        await message(
          'error',
          t('vault:importFailed'),
          error instanceof Error ? error.message : undefined,
        );
        return;
      }
      if (result === null) return;

      await message(
        'info',
        t('vault:importDone', {
          profiles: result.sshProfiles,
          sites: result.transferSites,
          secrets: result.secrets,
        }),
        skippedDetail(result, t),
      );
    },
  };
}
