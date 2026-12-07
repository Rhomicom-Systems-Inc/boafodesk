import type { TextMatch } from '@kentedesk/contracts';
import { findMatches, replaceInText } from './text-match';

/** Work sent to the matching worker. The pattern travels as source and flags. */
export type WorkerRequest =
  | {
      readonly type: 'search';
      readonly text: string;
      readonly source: string;
      readonly flags: string;
      readonly limit: number;
    }
  | {
      readonly type: 'replace';
      readonly text: string;
      readonly source: string;
      readonly flags: string;
      readonly replacement: string;
      readonly literal: boolean;
    };

export type WorkerResponse =
  | { readonly type: 'search'; readonly matches: TextMatch[] }
  | { readonly type: 'replace'; readonly text: string; readonly count: number };

/** Runs one request. Kept apart from the thread plumbing so tests can call it directly. */
export function handleRequest(request: WorkerRequest): WorkerResponse {
  const regex = new RegExp(request.source, request.flags);
  if (request.type === 'search') {
    return { type: 'search', matches: findMatches(request.text, regex, request.limit) };
  }
  const result = replaceInText(request.text, regex, request.replacement, request.literal);
  return { type: 'replace', text: result.text, count: result.count };
}
