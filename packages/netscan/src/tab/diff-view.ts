import type { ScanDiff, ScanHost, ScanHostField } from '@boafodesk/contracts';
import { el, type Translate } from './dom';
import { bestName, portText } from './hosts';

/** Most rows drawn per section. Larger diffs say how many are left out. */
export const DIFF_ROW_LIMIT = 500;

function fieldValue(host: ScanHost, field: ScanHostField, t: Translate): string {
  const withService = (port: number, service: string): string =>
    t('portWithService', { port, service });
  switch (field) {
    case 'mac':
      return host.mac ?? '';
    case 'vendor':
      return host.vendor ?? '';
    case 'reverseDns':
      return host.reverseDns ?? '';
    case 'mdnsName':
      return host.mdnsName ?? '';
    case 'netbiosName':
      return host.netbiosName ?? '';
    case 'openPorts':
      return portText(host, withService);
  }
}

function hostSummary(host: ScanHost, t: Translate): string {
  const withService = (port: number, service: string): string =>
    t('portWithService', { port, service });
  return [bestName(host), host.mac, host.vendor, portText(host, withService)]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ');
}

function section(
  t: Translate,
  heading: string,
  count: number,
  items: readonly HTMLElement[],
): HTMLElement {
  const list = el('ul', { class: 'kd-netscan-diff-list' }, ...items.slice(0, DIFF_ROW_LIMIT));
  return el(
    'section',
    { class: 'kd-netscan-diff-section', 'aria-label': heading },
    el('h4', {}, `${heading} (${count})`),
    count === 0 ? el('p', { class: 'kd-netscan-muted' }, t('diffNone')) : list,
    count > DIFF_ROW_LIMIT
      ? el('p', { class: 'kd-netscan-muted' }, t('diffMore', { count: count - DIFF_ROW_LIMIT }))
      : el('span'),
  );
}

/**
 * Builds the added, removed and changed sections of a diff. Changed fields are
 * wrapped in <mark> and also named in text, so color is never the only cue.
 */
export function renderDiff(diff: ScanDiff, t: Translate): HTMLElement {
  const plain = (host: ScanHost): HTMLElement =>
    el(
      'li',
      { 'data-ip': host.ip },
      el('span', { class: 'kd-netscan-ip' }, host.ip),
      ' ',
      hostSummary(host, t),
    );
  const changed = diff.changed.map((entry) => {
    const lines = entry.fields.map((fieldName) => {
      const before = fieldValue(entry.before, fieldName, t) || t('diffEmptyValue');
      const after = fieldValue(entry.after, fieldName, t) || t('diffEmptyValue');
      return el(
        'li',
        { 'data-field': fieldName },
        `${t(`field.${fieldName}`)}: `,
        el('mark', { class: 'kd-netscan-changed' }, t('diffChange', { before, after })),
      );
    });
    return el(
      'li',
      { 'data-ip': entry.after.ip },
      el('span', { class: 'kd-netscan-ip' }, entry.after.ip),
      el('ul', {}, ...lines),
    );
  });
  return el(
    'div',
    { class: 'kd-netscan-diff' },
    el(
      'p',
      { role: 'status' },
      t('compareSummary', {
        added: diff.added.length,
        removed: diff.removed.length,
        changed: diff.changed.length,
        unchanged: diff.unchanged,
      }),
    ),
    section(t, t('diffAdded'), diff.added.length, diff.added.map(plain)),
    section(t, t('diffRemoved'), diff.removed.length, diff.removed.map(plain)),
    section(t, t('diffChanged'), diff.changed.length, changed),
  );
}
