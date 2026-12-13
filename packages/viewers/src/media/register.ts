import {
  IMAGE_KIND_ID,
  IMAGE_VIEW_EXTENSIONS,
  IMAGE_VIEW_MAX_BYTES,
  PDF_KIND_ID,
  PDF_VIEW_MAX_BYTES,
  type FileHandler,
  type RendererRegistry,
} from '@boafodesk/contracts';
import { imageStateSchema } from './image/image-state';
import { createImageTabKind } from './image/image-tab';
import { pdfStateSchema } from './pdf/pdf-state';
import { createPdfTabKind } from './pdf/pdf-tab';
import { mediaStrings } from './strings';

const NAMESPACE = 'viewers';

type StateSchema = typeof imageStateSchema | typeof pdfStateSchema;

function handler(
  kindId: string,
  schema: StateSchema,
  extensions: readonly string[],
  priority: number,
  maxBytes: number,
): FileHandler {
  return {
    kindId,
    extensions,
    priority,
    maxBytes,
    // A file over the limit is refused with a message, not handed on to the code editor.
    finalWhenTooLarge: true,
    createInit: (path) => ({ path }),
    pathOf: (state) => {
      const parsed = schema.safeParse(state);
      return parsed.success ? parsed.data.path : null;
    },
  };
}

/** Registers the image and PDF tab kinds, their strings and the files they open. */
export function registerMediaViewers(registry: RendererRegistry): void {
  registry.registerTranslations(NAMESPACE, 'en', mediaStrings);
  registry.registerTabKind(createImageTabKind());
  registry.registerTabKind(createPdfTabKind());
  registry.registerFileHandler(
    handler(IMAGE_KIND_ID, imageStateSchema, IMAGE_VIEW_EXTENSIONS, 10, IMAGE_VIEW_MAX_BYTES),
  );
  // SVG is also text. The preview viewer and the code editor rank above this one,
  // so a double click opens the picture only when nothing else claims the file.
  registry.registerFileHandler(
    handler(IMAGE_KIND_ID, imageStateSchema, ['svg'], -10, IMAGE_VIEW_MAX_BYTES),
  );
  registry.registerFileHandler(
    handler(PDF_KIND_ID, pdfStateSchema, ['pdf'], 10, PDF_VIEW_MAX_BYTES),
  );
}
