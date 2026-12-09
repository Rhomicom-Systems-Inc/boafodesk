// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { TransferJob } from '@boafodesk/contracts';
import { FakeApi, flush, key, translate } from './fake-api';
import { QueuePanel } from './queue-panel';

const job = (jobId: string, extra: Partial<TransferJob> = {}): TransferJob => ({
  jobId,
  batchId: 'b1',
  connectionId: 'c1',
  server: 'alice@example.com:21 (FTPS)',
  direction: 'download',
  localPath: `/home/me/${jobId}.txt`,
  remotePath: `/srv/${jobId}.txt`,
  bytesTotal: 100,
  bytesDone: 25,
  rate: 0,
  state: 'queued',
  attempts: 0,
  ...extra,
});

function setup(jobs: TransferJob[] = [job('one'), job('two')]): {
  api: FakeApi;
  panel: QueuePanel;
} {
  const api = new FakeApi();
  api.handle('transfer:queue:list', () => jobs);
  const panel = new QueuePanel(api, translate);
  document.body.append(panel.element);
  return { api, panel };
}

const rows = (panel: QueuePanel): HTMLElement[] => [
  ...panel.element.querySelectorAll<HTMLElement>('[role=option]'),
];
const buttonNamed = (panel: QueuePanel, name: string): HTMLButtonElement =>
  [...panel.element.querySelectorAll('button')].find((b) => b.textContent === name)!;

afterEach(() => {
  document.body.replaceChildren();
});

describe('QueuePanel', () => {
  it('shows file, direction, server, progress and state', async () => {
    const { panel } = setup([job('one', { state: 'running', rate: 2048, error: undefined })]);
    await panel.load();
    const [row] = rows(panel);
    expect(row?.textContent).toContain('one.txt');
    expect(row?.textContent).toContain('download');
    expect(row?.textContent).toContain('alice@example.com:21 (FTPS)');
    expect(row?.textContent).toContain('job.running');
    expect(row?.textContent).toContain('rate {"rate":"2.0 KB"}');
    expect(row?.querySelector('progress')?.value).toBe(25);
  });

  it('applies events that arrive while the list loads, then later ones', async () => {
    const { api, panel } = setup([job('one')]);
    const loading = panel.load();
    api.emit('transfer:queue', { jobs: [job('one', { state: 'running' })], removed: [] });
    await loading;
    expect(rows(panel)[0]?.textContent).toContain('job.running');
    api.emit('transfer:queue', {
      jobs: [job('one', { state: 'error', error: 'Disk full' })],
      removed: [],
    });
    expect(rows(panel)[0]?.textContent).toContain('Disk full');
    api.emit('transfer:queue', { jobs: [], removed: ['one'] });
    expect(rows(panel)).toHaveLength(0);
  });

  it('acts on the selection, or on every job when nothing is selected', async () => {
    const { api, panel } = setup();
    await panel.load();
    buttonNamed(panel, 'pause').click();
    rows(panel)[1]?.click();
    buttonNamed(panel, 'retry').click();
    buttonNamed(panel, 'removeFinished').click();
    await flush();
    expect(api.requests('transfer:queue:control')).toEqual([
      { action: 'pause' },
      { action: 'retry', jobIds: ['two'] },
      { action: 'remove' },
    ]);
  });

  it('selects with the keyboard', async () => {
    const { api, panel } = setup();
    await panel.load();
    rows(panel)[0]?.click();
    const list = panel.element.querySelector('[role=listbox]')!;
    key(list, 'ArrowDown', { shiftKey: true });
    expect(rows(panel).map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'true']);
    expect(document.activeElement).toBe(rows(panel)[1]);
    key(list, 'Delete');
    await flush();
    expect(api.requests('transfer:queue:control')).toEqual([
      { action: 'cancel', jobIds: ['one', 'two'] },
    ]);
  });

  it('disables actions when empty, supports Shift-click and Ctrl+A, and updates rows in place', async () => {
    const emptySetup = setup([]);
    expect(buttonNamed(emptySetup.panel, 'pause').disabled).toBe(true);
    await emptySetup.panel.load();
    expect(buttonNamed(emptySetup.panel, 'pause').disabled).toBe(true);

    const { api, panel } = setup([job('one'), job('two'), job('three')]);
    await panel.load();
    expect(buttonNamed(panel, 'pause').disabled).toBe(false);

    const initialRow = rows(panel)[0]!;
    api.emit('transfer:queue', {
      jobs: [job('one', { state: 'running', bytesDone: 50, rate: 1024 })],
      removed: [],
    });
    expect(rows(panel)[0]).toBe(initialRow);
    expect(initialRow.querySelector('progress')?.value).toBe(50);

    rows(panel)[0]?.click();
    rows(panel)[2]?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(rows(panel).map((row) => row.getAttribute('aria-selected'))).toEqual([
      'true',
      'true',
      'true',
    ]);

    const list = panel.element.querySelector('[role=listbox]')!;
    key(list, 'Escape');
    expect(rows(panel).map((row) => row.getAttribute('aria-selected'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    key(list, 'A', { ctrlKey: true });
    expect(rows(panel).map((row) => row.getAttribute('aria-selected'))).toEqual([
      'true',
      'true',
      'true',
    ]);
  });

  it('stops listening when disposed', async () => {
    const { api, panel } = setup();
    await panel.load();
    panel.dispose();
    expect(api.listenerCount('transfer:queue')).toBe(0);
  });
});
