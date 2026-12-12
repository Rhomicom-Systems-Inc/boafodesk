import validateSchema from '@apidevtools/swagger-parser/lib/validators/schema';
import type { Warnings } from './warnings';

/** Most validation problems reported, so they leave room for other warnings. */
const VALIDATION_WARNINGS_MAX = 50;

/**
 * Checks the spec against the official Swagger 2.0 or OpenAPI 3.0 or 3.1
 * JSON Schema with swagger-parser's validator, on the parsed document as
 * it is: $refs are not dereferenced, so cycles and repeated references cost
 * nothing. Problems become warnings and never stop the spec from showing.
 */
export function validateSpec(root: unknown, warnings: Warnings): void {
  try {
    validateSchema(root);
  } catch (error) {
    const details = (error as { details?: unknown }).details;
    if (!Array.isArray(details)) {
      warnings.add('The spec could not be checked against the OpenAPI schema', null);
      return;
    }
    for (const detail of details.slice(0, VALIDATION_WARNINGS_MAX)) {
      const path =
        typeof detail?.instancePath === 'string' && detail.instancePath ? detail.instancePath : '/';
      const message = typeof detail?.message === 'string' ? detail.message : 'is not valid';
      warnings.add(`Schema check: ${path} ${message}`, path);
    }
    if (details.length > VALIDATION_WARNINGS_MAX) {
      warnings.add(
        `Schema check: ${details.length - VALIDATION_WARNINGS_MAX} more problems not listed`,
        null,
      );
    }
  }
}
