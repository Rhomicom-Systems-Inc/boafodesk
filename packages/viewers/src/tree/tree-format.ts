import { TREE_JSON_EXTENSIONS, TREE_XML_EXTENSIONS } from '@boafodesk/contracts';
import type { TreeFormat } from './tree-model';

export interface FormatChoice {
  readonly format: TreeFormat;
  /** JSON only: comments and trailing commas are allowed (`.jsonc`). */
  readonly allowComments: boolean;
}

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * XML or JSON by the file's extension. A file with another extension (the
 * user picked the tree from Open with) is XML when its first character that is
 * not white space is `<`, and strict JSON otherwise.
 */
export function chooseFormat(path: string, firstBytes: Uint8Array): FormatChoice {
  const extension = extensionOf(path);
  if ((TREE_XML_EXTENSIONS as readonly string[]).includes(extension)) {
    return { format: 'xml', allowComments: false };
  }
  if ((TREE_JSON_EXTENSIONS as readonly string[]).includes(extension)) {
    return { format: 'json', allowComments: extension === 'jsonc' };
  }
  for (const byte of firstBytes) {
    // Skip a UTF-8 byte order mark, spaces and line breaks.
    if (byte === 0xef || byte === 0xbb || byte === 0xbf) continue;
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    return { format: byte === 0x3c ? 'xml' : 'json', allowComments: false };
  }
  return { format: 'json', allowComments: false };
}
