import { z } from 'zod';
import {
  apiCollectionIdSchema,
  apiEnvironmentIdSchema,
  apiRequestSlugSchema,
  apiRequestTemplateSchema,
  linkFromInit,
  type ApiRequestTemplate,
} from '@boafodesk/contracts';

export function emptyTemplate(): ApiRequestTemplate {
  return {
    version: 1,
    name: 'New request',
    method: 'GET',
    url: '',
    pathParams: [],
    params: [],
    headers: [],
    body: { kind: 'none' },
    auth: { kind: 'none' },
  };
}

/** The collection a request belongs to, and the environment it runs in. */
export const collectionBindingSchema = z.object({
  collectionId: apiCollectionIdSchema,
  /** The saved request this tab shows, or null for one not saved yet. */
  slug: apiRequestSlugSchema.nullable().catch(null).default(null),
  environmentId: apiEnvironmentIdSchema.nullable().catch(null).default(null),
});
export type CollectionBinding = z.infer<typeof collectionBindingSchema>;

/** Where a request came from, when the API spec tab made it with Try it. */
export const fromSpecSchema = z.object({
  /** The spec was loaded from a URL, so local targets get a warning. */
  remote: z.boolean().catch(false).default(false),
  /** Spec text held `{{` and was changed so it cannot name a variable. */
  escaped: z.boolean().catch(false).default(false),
});
export type FromSpec = z.infer<typeof fromSpecSchema>;

/**
 * Saved state of a request tab: the template only. The response, secret
 * values and resolved text are never part of it. Token-like literals are
 * removed before it is written (see session-template.ts).
 */
export const requestTabStateSchema = z.object({
  template: apiRequestTemplateSchema.catch(emptyTemplate).default(emptyTemplate),
  collection: collectionBindingSchema.nullable().catch(null).default(null),
  fromSpec: fromSpecSchema.nullable().catch(null).default(null),
});
export type RequestTabState = z.infer<typeof requestTabStateSchema>;

/**
 * State for a new request tab. `{ link }` is a web address resolved by main:
 * a GET of it with no environment, no sign-in and no collection. Main already
 * removed any user, password, query and fragment. It is sent only on Send.
 */
export function createRequestTabState(init?: unknown): RequestTabState {
  const link = linkFromInit(init);
  if (link && (link.address.kind === 'http' || link.address.kind === 'https')) {
    return requestTabStateSchema.parse({ template: { ...emptyTemplate(), url: link.text } });
  }
  const source = typeof init === 'object' && init !== null && !Array.isArray(init) ? init : {};
  return requestTabStateSchema.parse({ ...source });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreRequestTabState(saved: unknown): RequestTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return requestTabStateSchema.parse(source);
}
