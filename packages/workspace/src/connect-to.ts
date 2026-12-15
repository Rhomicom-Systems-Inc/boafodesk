import {
  LINK_ADDRESS_MAX,
  LINK_KINDS,
  openAddress,
  type BoafodeskApi,
  type LinkKind,
  type LinkParseError,
  type ResolvedLink,
  type QuickPickItem,
  type WorkbenchServices,
} from '@boafodesk/contracts';

type Choice =
  { action: 'open'; text: string; kind?: LinkKind } | { action: 'clear' } | { action: 'none' };

type Api = Pick<BoafodeskApi, 'invoke'>;

/**
 * The Connect to picker. Typed text is resolved by main, which shows the kind,
 * the target and the saved session the address will use. Nothing connects
 * until the user picks an item, and an address without an exact saved session
 * opens a filled-in tab that waits for Connect.
 */
export async function connectTo(services: WorkbenchServices, api: Api): Promise<void> {
  const t = (key: string, values?: Record<string, string | number>) =>
    services.translate(`workspace:links.${key}`, values);
  const recent = await api.invoke('link:recent:list');
  const describe = (result: ResolvedLink): string => {
    const kind = t(`kind.${result.address.kind}`);
    if (result.session) return t('usesSession', { kind, name: result.session.name });
    if (result.tunnel) return t('suggestsTunnel', { kind, name: result.tunnel.name });
    return t('noSession', { kind });
  };
  const resolved = async (
    text: string,
    kind?: LinkKind,
  ): Promise<QuickPickItem<Choice> | LinkParseError> => {
    const result = await api.invoke('link:resolve', { text, kind, remember: false });
    if (!result.ok) return result.error;
    return { label: result.text, detail: describe(result), value: { action: 'open', text, kind } };
  };
  const choice = await services.showQuickPick<Choice>({
    placeholder: t('placeholder'),
    async items(query) {
      const text = query.trim();
      const needle = text.toLowerCase();
      const recentItems: QuickPickItem<Choice>[] = recent
        .filter((item) => item.text.toLowerCase().includes(needle))
        .map((item) => ({
          label: item.text,
          detail: t('recentDetail', { kind: t(`kind.${item.kind}`) }),
          value: { action: 'open', text: item.text },
        }));
      if (text === '') {
        if (recent.length === 0) return [];
        return [...recentItems, { label: t('clearRecent'), value: { action: 'clear' } }];
      }
      if (text.length > LINK_ADDRESS_MAX) {
        return [{ label: t('error.too-long'), value: { action: 'none' } }];
      }
      const first = await resolved(text);
      if (typeof first !== 'string') {
        return [first, ...recentItems.filter((item) => item.label !== first.label)];
      }
      if (first !== 'kind') return [{ label: t(`error.${first}`), value: { action: 'none' } }];
      // A bare host: one item per kind, and the user picks.
      const perKind = await Promise.all(LINK_KINDS.map((kind) => resolved(text, kind)));
      return perKind.filter((item) => typeof item !== 'string');
    },
  });
  if (!choice || choice.action === 'none') return;
  if (choice.action === 'clear') {
    await api.invoke('link:recent:clear');
    services.showStatus(t('recentCleared'));
    return;
  }
  await openAddress(services, api, { text: choice.text, kind: choice.kind, remember: true });
}
