import { z } from 'zod';
import { speedProviderIdSchema } from '@boafodesk/contracts';

/**
 * Messages between main and the hidden speed-test page, sent over a
 * MessagePort that main hands to the page. The page has no other channel to
 * main. Both sides validate every message with these schemas.
 */

const testId = z.string().min(1).max(128);
const bps = z.number().nonnegative().nullable();
const ms = z.number().nonnegative().nullable();

export const runnerRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('run'),
    testId,
    provider: speedProviderIdSchema,
    /** Required for "librespeed": the server's base URL. */
    libreSpeedUrl: z.string().max(2048).optional(),
    /** True when the user turned on speed.recordPublicIp: the page then looks up the public IP. */
    recordPublicIp: z.boolean().optional(),
  }),
  z.object({ type: z.literal('cancel'), testId }),
]);
export type RunnerRequest = z.infer<typeof runnerRequestSchema>;

export const runnerPhaseSchema = z.enum(['starting', 'latency', 'download', 'upload']);

export const runnerEventSchema = z.discriminatedUnion('type', [
  /** The page is loaded and listening on the port. */
  z.object({ type: z.literal('ready') }),
  z.object({
    type: z.literal('progress'),
    testId,
    phase: runnerPhaseSchema,
    progress: z.number().min(0).max(1),
    downloadBps: bps,
    uploadBps: bps,
    latencyMs: ms,
  }),
  z.object({
    type: z.literal('result'),
    testId,
    downloadBps: bps,
    uploadBps: bps,
    latencyMs: ms,
    jitterMs: ms,
    server: z.string().max(256).nullable(),
    /** The public IP address the provider saw, or null. Main checks it again. */
    publicIp: z.string().max(64).nullable(),
  }),
  /** message is shown to the user, so it must not carry page internals. */
  z.object({ type: z.literal('error'), testId, message: z.string().max(1024) }),
]);
export type RunnerEvent = z.infer<typeof runnerEventSchema>;
