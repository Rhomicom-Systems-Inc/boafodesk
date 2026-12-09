import { describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const initialize = vi.fn((config: Record<string, unknown>) => {
  calls.push(`init ${String(config['theme'])}`);
});
const render = vi.fn(async (id: string, source: string) => {
  calls.push(`render ${source}`);
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { svg: `<svg id="${id}"></svg>` };
});

vi.mock('mermaid', () => ({ default: { initialize, render } }));

const { renderMermaid, runMermaidExclusive } = await import('./mermaid');

describe('renderMermaid', () => {
  it('sets its secure settings before every render', async () => {
    await renderMermaid('graph A');
    await runMermaidExclusive(async (mermaid) => {
      mermaid.initialize({ theme: 'default' });
    });
    await renderMermaid('graph B');
    expect(calls).toEqual([
      'init dark',
      'render graph A',
      'init default',
      'init dark',
      'render graph B',
    ]);
    const config = initialize.mock.calls[0]![0];
    expect(config).toMatchObject({
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
    });
    expect(config['secure']).toEqual(
      expect.arrayContaining(['themeCSS', 'themeVariables', 'fontFamily', 'htmlLabels']),
    );
  });

  it('runs other tasks only between renders', async () => {
    calls.length = 0;
    const rendering = renderMermaid('graph C');
    const task = runMermaidExclusive(async () => {
      calls.push('task');
      return 7;
    });
    await expect(task).resolves.toBe(7);
    await rendering;
    expect(calls).toEqual(['init dark', 'render graph C', 'task']);
  });

  it('keeps the queue going after a task fails', async () => {
    await expect(
      runMermaidExclusive(async () => {
        throw new Error('broken');
      }),
    ).rejects.toThrow('broken');
    await expect(renderMermaid('graph D')).resolves.toEqual({
      svg: expect.stringContaining('<svg') as unknown,
    });
  });

  it('uses light theme from inline colorScheme or computed fallback when inline is unset', async () => {
    const doc = document.implementation.createHTMLDocument('mermaid');
    doc.documentElement.style.colorScheme = 'light';
    calls.length = 0;
    await renderMermaid('graph E', doc);
    expect(calls).toEqual(['init default', 'render graph E']);

    doc.documentElement.style.colorScheme = '';
    const win = {
      getComputedStyle: () => ({ colorScheme: 'light' }),
    };
    const fallbackDoc = {
      documentElement: doc.documentElement,
      defaultView: win,
      getElementById: (id: string) => doc.getElementById(id),
    } as unknown as Document;
    calls.length = 0;
    await renderMermaid('graph F', fallbackDoc);
    expect(calls).toEqual(['init default', 'render graph F']);

    doc.documentElement.style.colorScheme = 'dark';
    calls.length = 0;
    await renderMermaid('graph G', fallbackDoc);
    expect(calls).toEqual(['init dark', 'render graph G']);
  });
});
