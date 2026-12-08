import { z } from 'zod';
import { savedScanIdSchema, scanIdSchema, scanTargetTextSchema } from '@boafodesk/contracts';

export const PORT_PROFILE_KINDS = ['none', 'common', 'custom', 'full'] as const;

/**
 * Saved state of a scanner tab: the last form values, the saved scan it was
 * showing, and the scan it started (so closing the tab can cancel it). Each
 * field falls back to its default, so state saved by another version never
 * stops the tab from opening.
 */
export const scannerTabStateSchema = z.object({
  target: scanTargetTextSchema.catch('').default(''),
  profile: z.enum(PORT_PROFILE_KINDS).catch('common').default('common'),
  customPorts: z.string().max(1024).catch('').default(''),
  resolveNames: z.boolean().catch(true).default(true),
  savedId: savedScanIdSchema.nullable().catch(null).default(null),
  scanId: scanIdSchema.nullable().catch(null).default(null),
  vendorNoticeDismissed: z.boolean().catch(false).default(false),
});
export type ScannerTabState = z.infer<typeof scannerTabStateSchema>;

export function createScannerTabState(init?: Partial<ScannerTabState>): ScannerTabState {
  return scannerTabStateSchema.parse({ ...init });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreScannerTabState(saved: unknown): ScannerTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return scannerTabStateSchema.parse(source);
}
