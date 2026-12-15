import { TREE_VIEW_MAX_BYTES } from '@boafodesk/contracts';
import { parseJson } from './json-parse';
import { modelBuffers, type TreeFormat, type TreeParseResult } from './tree-model';
import { parseXml } from './xml-parse';

/** What the tab sends to the parser worker. The file arrives in order, then `parse` starts the work. */
export type WorkerRequest =
  | { readonly type: 'begin'; readonly size: number }
  | { readonly type: 'chunk'; readonly data: Uint8Array }
  | {
      readonly type: 'parse';
      readonly format: TreeFormat;
      /** For JSON: comments and trailing commas are allowed. */
      readonly allowComments: boolean;
    };

export type WorkerResponse =
  | { readonly type: 'result'; readonly result: TreeParseResult }
  | { readonly type: 'failed'; readonly message: string };

export type PostToTab = (message: WorkerResponse, transfer: Transferable[]) => void;

/**
 * The worker's whole behavior, apart from the `self` it listens on. The worker
 * cannot call IPC, so the tab hands it the file in pieces. It never reads a
 * file or opens a connection: it only turns the bytes it was given into a tree.
 */
export function createWorkerHandler(post: PostToTab): (request: WorkerRequest) => void {
  let bytes: Uint8Array | null = null;
  let filled = 0;

  const fail = (message: string): void => {
    bytes = null;
    post({ type: 'failed', message }, []);
  };

  return (request) => {
    if (request.type === 'begin') {
      if (request.size > TREE_VIEW_MAX_BYTES) {
        fail('The file is too large for the tree.');
        return;
      }
      bytes = new Uint8Array(request.size);
      filled = 0;
      return;
    }
    if (request.type === 'chunk') {
      if (bytes === null || filled + request.data.length > bytes.length) {
        fail('The file changed while it was being read.');
        return;
      }
      bytes.set(request.data, filled);
      filled += request.data.length;
      return;
    }
    if (bytes === null || filled !== bytes.length) {
      fail('The file was not read completely.');
      return;
    }
    const input = bytes;
    bytes = null;
    try {
      const result =
        request.format === 'xml'
          ? parseXml(input)
          : parseJson(input, { allowComments: request.allowComments });
      post({ type: 'result', result }, result.model ? modelBuffers(result.model) : []);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  };
}
