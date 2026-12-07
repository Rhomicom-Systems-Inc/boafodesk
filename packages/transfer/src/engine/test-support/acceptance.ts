import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import type { TransferJob } from '@kentedesk/contracts';
import { PART_SUFFIX } from '../transfer';
import type { EngineHarness } from './harness';

/**
 * The queue acceptance check, shared by protocols: upload a tree of files of
 * mixed sizes, cut the network while a large file is moving, let automatic
 * retries finish the work, and compare SHA-256 hashes. Then the same for a
 * download of that tree.
 */
export interface QueueAcceptanceOptions {
  harness: EngineHarness;
  /** The connection to queue on. A function when it changes, e.g. after `afterCut` reconnected. */
  connectionId: string | (() => string);
  /** An existing remote folder. The check creates "source" inside it. */
  remoteDir: string;
  /** SHA-256 (hex) of a remote file, computed on the server side. */
  remoteHash(remotePath: string): Promise<string>;
  /** Cuts every connection to the server, as a lost network would. */
  cutNetwork(): void | Promise<void>;
  /**
   * Runs after each cut while the queue waits, for protocols whose recovery
   * needs more than automatic retries: SFTP connects again and moves the
   * jobs to the new connection, as the app does.
   */
  afterCut?(): void | Promise<void>;
  /** An empty local folder for the source and downloaded trees. */
  workDir: string;
  /** Total files. Default 500. */
  fileCount?: number;
  /** Sizes of the large files. Default 1, 2, 4 and 8 MB, twice. */
  largeSizes?: number[];
  /** Limit for each direction. Default 60 s. */
  timeoutMs?: number;
  /** Automatic retries. Default 5. */
  retries?: number;
}

export interface DirectionResult {
  ms: number;
  /** Jobs that needed more than one attempt. */
  retried: number;
  /** Whether the network was cut while a large file was moving. */
  cutMidFile: boolean;
}

export interface QueueAcceptanceResult {
  upload: DirectionResult;
  download: DirectionResult;
}

const MB = 1024 * 1024;

interface SourceFile {
  /** Path relative to the source folder, with "/" separators. */
  path: string;
  size: number;
  hash: string;
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hashLocalFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** Writes the source tree: large files first, then small ones over nested folders. */
async function createSourceTree(
  root: string,
  fileCount: number,
  largeSizes: number[],
): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  const add = async (path: string, data: Buffer): Promise<void> => {
    const full = join(root, ...path.split('/'));
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, data);
    files.push({ path, size: data.length, hash: sha256(data) });
  };
  for (const [index, size] of largeSizes.entries()) {
    await add(`0-large/file-${index}.bin`, randomBytes(size));
  }
  const small = fileCount - largeSizes.length;
  for (let index = 0; index < small; index += 1) {
    const folder = `dir-${index % 10}/sub-${index % 3}`;
    // Mostly a few KB, some up to 256 KB, one empty file.
    const size =
      index === 0
        ? 0
        : index % 25 === 0
          ? 64 * 1024 + (index % 7) * 32 * 1024
          : (index * 337) % 8192;
    await add(`${folder}/small-${index}.dat`, randomBytes(size));
  }
  await mkdir(join(root, 'empty-folder'));
  return files;
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

/** Queues one batch, cuts the network mid-file, and waits for every job to finish. */
async function runBatch(
  options: QueueAcceptanceOptions,
  batchId: string,
  direction: 'upload' | 'download',
  source: string,
  targetDir: string,
  files: SourceFile[],
): Promise<DirectionResult> {
  const h = options.harness;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const started = Date.now();
  const connectionId =
    typeof options.connectionId === 'string' ? options.connectionId : options.connectionId();
  h.send({
    type: 'queueAdd',
    batchId,
    connectionId,
    server: 'acceptance',
    direction,
    sources: [source],
    targetDir,
  });
  const jobs = (): TransferJob[] => h.batch(batchId);
  const failed = (): TransferJob | undefined => jobs().find((job) => job.state === 'error');
  const movingLarge = (): boolean =>
    jobs().some(
      (job) =>
        job.state === 'running' &&
        (job.bytesTotal ?? 0) >= MB &&
        // An upload may have handed every byte to the socket and still be waiting for the server.
        job.bytesDone > 0,
    );
  const allDone = (): boolean =>
    jobs().length === files.length && jobs().every((job) => job.state === 'done');

  await h.waitFor(() => movingLarge() || allDone() || !!failed(), timeoutMs, `${direction} start`);
  const cutMidFile = movingLarge();
  await options.cutNetwork();
  await options.afterCut?.();
  await h.waitFor(
    () => allDone() || !!failed(),
    timeoutMs,
    `${direction} of ${files.length} files`,
  );
  const broken = failed();
  if (broken) throw new Error(`${direction} of ${broken.remotePath} failed: ${broken.error ?? ''}`);
  return {
    ms: Date.now() - started,
    retried: jobs().filter((job) => job.attempts > 1).length,
    cutMidFile,
  };
}

async function compare(
  files: SourceFile[],
  hashOf: (file: SourceFile) => Promise<string>,
  where: string,
): Promise<void> {
  for (const file of files) {
    const hash = await hashOf(file);
    if (hash !== file.hash) throw new Error(`${where}: ${file.path} has another SHA-256`);
  }
}

export async function runQueueAcceptance(
  options: QueueAcceptanceOptions,
): Promise<QueueAcceptanceResult> {
  const h = options.harness;
  h.send({ type: 'configure', maxConnectionsPerServer: 2, retries: options.retries ?? 5 });
  const sourceRoot = join(options.workDir, 'source');
  const files = await createSourceTree(
    sourceRoot,
    options.fileCount ?? 500,
    options.largeSizes ?? [1 * MB, 2 * MB, 4 * MB, 8 * MB, 1 * MB, 2 * MB, 4 * MB, 8 * MB],
  );

  const upload = await runBatch(
    options,
    'acceptance-up',
    'upload',
    sourceRoot,
    options.remoteDir,
    files,
  );
  const remoteRoot = posix.join(options.remoteDir, 'source');
  await compare(files, (file) => options.remoteHash(posix.join(remoteRoot, file.path)), 'upload');

  const downloadDir = join(options.workDir, 'download');
  await mkdir(downloadDir);
  const download = await runBatch(
    options,
    'acceptance-down',
    'download',
    remoteRoot,
    downloadDir,
    files,
  );
  const downloaded = join(downloadDir, 'source');
  await compare(
    files,
    (file) => hashLocalFile(join(downloaded, ...file.path.split('/'))),
    'download',
  );
  const present = await listFiles(downloaded);
  const leftovers = present.filter((path) => path.endsWith(PART_SUFFIX));
  if (leftovers.length > 0) throw new Error(`Partial files left: ${leftovers.join(', ')}`);
  if (present.length !== files.length) {
    throw new Error(`Downloaded ${present.length} files, expected ${files.length}`);
  }
  return { upload, download };
}
