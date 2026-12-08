import { z } from 'zod';
import { windowSessionSchema } from '@boafodesk/contracts';

/**
 * The session file (`session.json` in user data) holds every window of the
 * last run. Its `version` grows whenever the shape changes; each step has a
 * migration from the version before, and old files are upgraded on read.
 */
export const SESSION_VERSION = 1;

export const boundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive().max(100_000),
  height: z.number().int().positive().max(100_000),
});
export type Bounds = z.infer<typeof boundsSchema>;

export const savedWindowSchema = z.object({
  /** Size and position when not maximized or full screen. null until known. */
  bounds: boundsSchema.nullable(),
  maximized: z.boolean(),
  /** Full screen chosen by the user. Full screen that only distraction-free mode turned on does not count. */
  fullScreen: z.boolean(),
  distractionFree: z.boolean(),
  /**
   * The window was closed from the crash dialog. Its tabs come back as
   * placeholders that run no kind code until the user loads them.
   */
  crashed: z.boolean().optional(),
  /** What the renderer last reported, or null if it never did. */
  session: windowSessionSchema.nullable(),
});
export type SavedWindow = z.infer<typeof savedWindowSchema>;

export const sessionFileSchema = z.object({
  version: z.literal(SESSION_VERSION),
  windows: z.array(savedWindowSchema).max(100),
});
export type SessionFile = z.infer<typeof sessionFileSchema>;

/** Turns a file of version `from` into version `from + 1`. */
export interface SessionMigration {
  readonly from: number;
  migrate(data: Record<string, unknown>): Record<string, unknown>;
}

/** Version 1 is the first version, so there is nothing to migrate yet. */
export const sessionMigrations: readonly SessionMigration[] = [];

export type MigrateResult =
  { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

/** Applies migrations in order until `data` reaches `target`. */
export function migrate(
  raw: unknown,
  migrations: readonly SessionMigration[],
  target: number,
): MigrateResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'The session is not an object' };
  }
  let data = raw as Record<string, unknown>;
  const version = data['version'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, error: 'The session has no valid version' };
  }
  if (version > target) {
    return { ok: false, error: `The session was written by a newer version (${version})` };
  }
  for (let current = version; current < target; current += 1) {
    const step = migrations.find((m) => m.from === current);
    if (!step) return { ok: false, error: `No migration from session version ${current}` };
    data = { ...step.migrate(data), version: current + 1 };
  }
  return { ok: true, data };
}

export type ParseResult = { ok: true; file: SessionFile } | { ok: false; error: string };

/** Reads the text of a session file of any known version. */
export function parseSessionFile(
  text: string,
  migrations: readonly SessionMigration[] = sessionMigrations,
): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The session file is not valid JSON' };
  }
  const migrated = migrate(raw, migrations, SESSION_VERSION);
  if (!migrated.ok) return migrated;
  const parsed = sessionFileSchema.safeParse(migrated.data);
  if (!parsed.success) return { ok: false, error: 'The session file has an invalid shape' };
  return { ok: true, file: parsed.data };
}
