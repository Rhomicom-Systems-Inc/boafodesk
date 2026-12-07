import { Plugin } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { LiveFeatures } from './features';

function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((file) => file.type.startsWith('image/'));
}

/** Inserts image nodes at `pos`, or at the selection when `pos` is null. */
function insertImages(
  view: EditorView,
  pos: number | null,
  images: ReadonlyArray<{ src: string; alt: string }>,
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

/** Hands pasted and dropped image files to the tab, which saves them next to the document. */
export function imageFilesPlugin(features: LiveFeatures): Plugin {
  return new Plugin({
    props: {
      handlePaste: (view, event) => {
        const files = imageFiles(event.clipboardData?.files);
        if (files.length === 0 || !features.handleImageFiles) return false;
        return features.handleImageFiles(files, 'paste', (images) =>
          insertImages(view, null, images),
        );
      },
      handleDrop: (view, event) => {
        const files = imageFiles(event.dataTransfer?.files);
        if (files.length === 0 || !features.handleImageFiles) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        const handled = features.handleImageFiles(files, 'drop', (images) =>
          insertImages(view, pos, images),
        );
        if (handled) event.preventDefault();
        return handled;
      },
    },
  });
}
