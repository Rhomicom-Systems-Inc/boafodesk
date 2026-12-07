import { readFileSync } from 'node:fs';

/** Reads a sample file from the fixtures folder. */
export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}
