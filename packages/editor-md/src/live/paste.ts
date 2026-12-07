import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { ImageLink, LiveFeatures } from './features';

function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((file) => file.type.startsWith('image/'));
}

/** Inserts image nodes at `pos`, or at the selection when `pos` is null. */
export function insertImages(
  view: EditorView,
  pos: number | null,
  images: readonly ImageLink[],
): void {
  if (view.isDestroyed || images.length === 0) return;
  const type = view.state.schema.nodes['image'];
  if (!type) return;
  const nodes = images.map((image) => type.create({ src: image.src, alt: image.alt, title: '' }));
  let tr = view.state.tr;
  if (pos === null) {
    tr = tr.replaceSelectionWith(nodes[0]!);
    for (const node of nodes.slice(1)) tr = tr.insert(tr.selection.to, node);
  } else {
    const at = Math.min(pos, tr.doc.content.size);
    for (const node of [...nodes].reverse()) tr = tr.insert(at, node);
  }
  view.dispatch(tr.scrollIntoView());
}

type DropMeta = { add: [number, number] } | { remove: number };

/** Drop positions waiting for their images to be saved, by drop id, moved along with each edit. */
const drops = new PluginKey<ReadonlyMap<number, number>>('kd-image-drops');
let nextDrop = 0;

/** Hands pasted and dropped image files to the tab, which saves them next to the document. */
export function imageFilesPlugin(features: LiveFeatures): Plugin {
  return new Plugin({
    key: drops,
    state: {
      init: () => new Map<number, number>(),
      apply: (tr, value) => {
        const meta = tr.getMeta(drops) as DropMeta | undefined;
        if (!tr.docChanged && !meta) return value;
        const next = new Map<number, number>();
        for (const [id, pos] of value) next.set(id, tr.mapping.map(pos));
        if (meta && 'add' in meta) next.set(...meta.add);
        if (meta && 'remove' in meta) next.delete(meta.remove);
        return next;
      },
    },
    props: {
      handlePaste: (view, event) => {
        const files = imageFiles(event.clipboardData?.files);
        if (files.length === 0 || !features.handleImageFiles) return false;
        return features.handleImageFiles(files, 'paste', (images) => {
          if (view.isDestroyed) return false;
          insertImages(view, null, images);
          return true;
        });
      },
      handleDrop: (view, event) => {
        const files = imageFiles(event.dataTransfer?.files);
        if (files.length === 0 || !features.handleImageFiles) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        const id = ++nextDrop;
        const handled = features.handleImageFiles(files, 'drop', (images) => {
          if (view.isDestroyed) return false;
          const mapped = drops.getState(view.state)?.get(id) ?? null;
          view.dispatch(view.state.tr.setMeta(drops, { remove: id } satisfies DropMeta));
          insertImages(view, mapped, images);
          return true;
        });
        if (handled) {
          event.preventDefault();
          if (pos !== null) view.dispatch(view.state.tr.setMeta(drops, { add: [id, pos] }));
        }
        return handled;
      },
    },
  });
}
