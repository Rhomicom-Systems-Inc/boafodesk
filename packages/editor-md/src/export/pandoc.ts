import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';

export type PandocFormat = 'docx' | 'epub';

export const PANDOC_TIMEOUT_MS = 60_000;
export const PANDOC_RECHECK_MS = 60_000;
const MAX_ERROR_CHARS = 500;

/** Where pandoc is looked for, in order: PATH first, then the usual install folders. */
export function pandocCandidates(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const windows = platform === 'win32';
  const { delimiter, join } = windows ? win32 : posix;
  const name = windows ? 'pandoc.exe' : 'pandoc';
  const folders = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((p) => p !== '');
  if (windows) {
    if (env['LOCALAPPDATA']) folders.push(join(env['LOCALAPPDATA'], 'Pandoc'));
    if (env['ProgramFiles']) folders.push(join(env['ProgramFiles'], 'Pandoc'));
  } else {
    folders.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }
  return [...new Set(folders)].map((folder) => join(folder, name));
}

export function findPandoc(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  return pandocCandidates(platform, env).find((candidate) => exists(candidate)) ?? null;
}

/** Oldest pandoc with the --sandbox switch. */
export const PANDOC_SANDBOX_MIN_VERSION: readonly [number, number] = [2, 15];

/** The "major.minor" of a version line such as "pandoc 3.1.2" or "pandoc.exe 2.19". */
export function parsePandocVersion(line: string | null): [number, number] | null {
  const match = /(\d+)\.(\d+)/.exec(line ?? '');
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** False when the version is older than 2.15 or cannot be read. */
export function pandocSupportsSandbox(line: string | null): boolean {
  const version = parsePandocVersion(line);
  if (!version) return false;
  const [major, minor] = version;
  const [minMajor, minMinor] = PANDOC_SANDBOX_MIN_VERSION;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/**
 * Markdown reader without the extensions that let a document reach outside
 * itself: raw HTML and TeX (includes, embedded files) and YAML metadata
 * blocks (cover images, style sheets, include files).
 */
export const PANDOC_READER =
  'markdown-raw_html-raw_tex-raw_attribute-yaml_metadata_block+tex_math_dollars+pipe_tables+task_lists';

/** Arguments for one conversion. Passed as an array, never through a shell. */
export function buildPandocArgs(options: {
  format: PandocFormat;
  outputPath: string;
  title: string;
}): string[] {
  const args = ['--sandbox', '-f', PANDOC_READER, '-t', options.format, '-o', options.outputPath];
  if (options.format === 'epub') args.push('--metadata', `title=${options.title}`);
  return args;
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type RunProcess = (
  binary: string,
  args: readonly string[],
  input: string | null,
  timeoutMs: number,
) => Promise<ProcessResult>;

/** Runs a program without a shell. Rejects when it cannot start or runs past the timeout. */
export const runProcess: RunProcess = (binary, args, input, timeoutMs) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(binary, [...args], { shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start pandoc: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`Pandoc did not finish within ${timeoutMs / 1000} seconds.`));
      else resolvePromise({ code, stdout, stderr });
    });
    // A pandoc that exits early closes stdin; the exit code reports that failure.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? '');
  });

export function pandocFailure(result: ProcessResult): Error {
  const detail = result.stderr.trim().slice(0, MAX_ERROR_CHARS);
  return new Error(`Pandoc failed (exit code ${result.code ?? 'unknown'}): ${detail}`.trimEnd());
}

export interface PandocProbeDeps {
  find(): string | null;
  run: RunProcess;
  now(): number;
}

export interface PandocStatus {
  available: boolean;
  version: string | null;
}

/**
 * Checks for pandoc once. A positive answer is kept for the session. A
 * negative one is kept for a minute, so installing pandoc takes effect
 * without a restart but the disk is not searched on every call.
 */
export function createPandocProbe(deps: PandocProbeDeps): () => Promise<PandocStatus> {
  let cached: { status: PandocStatus; at: number } | null = null;
  return async () => {
    if (cached && (cached.status.available || deps.now() - cached.at < PANDOC_RECHECK_MS)) {
      return cached.status;
    }
    let status: PandocStatus = { available: false, version: null };
    const binary = deps.find();
    if (binary) {
      try {
        const result = await deps.run(binary, ['--version'], null, 10_000);
        const first = result.stdout.split(/\r?\n/, 1)[0]?.trim() ?? '';
        if (result.code === 0 && first !== '') status = { available: true, version: first };
      } catch {
        status = { available: false, version: null };
      }
    }
    cached = { status, at: deps.now() };
    return status;
  };
}
