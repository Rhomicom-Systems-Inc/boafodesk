import type { Ctx } from '@milkdown/kit/ctx';
import { codeBlockSchema } from '@milkdown/kit/preset/commonmark';

/**
 * The commonmark code block keeps only the language of a fence's info
 * string, so `js title="a.js"` would come back as `js`. This keeps the rest
 * of the info string in a `meta` attribute and writes it back.
 */
export function keepCodeBlockMeta(ctx: Ctx): void {
  ctx.update(codeBlockSchema.key, (prev) => (innerCtx) => {
    const base = prev(innerCtx);
    return {
      ...base,
      attrs: { ...base.attrs, meta: { default: '', validate: 'string' } },
      parseMarkdown: {
        match: ({ type }) => type === 'code',
        runner: (state, node, type) => {
          const language = typeof node['lang'] === 'string' ? node['lang'] : '';
          const meta = typeof node['meta'] === 'string' ? node['meta'] : '';
          const value = typeof node.value === 'string' ? node.value : '';
          state.openNode(type, { language, meta });
          if (value) state.addText(value);
          state.closeNode();
        },
      },
      toMarkdown: {
        match: (node) => node.type.name === 'code_block',
        runner: (state, node) => {
          const meta = String(node.attrs['meta'] ?? '');
          state.addNode('code', undefined, node.textContent, {
            lang: node.attrs['language'],
            meta: meta === '' ? null : meta,
          });
        },
      },
    };
  });
}
