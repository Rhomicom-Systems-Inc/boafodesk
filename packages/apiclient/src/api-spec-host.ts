/**
 * Entry point of an api-spec-host utility process. Main forks one per spec
 * parse job and kills it when the job ends or runs too long. It has no
 * network and reads no files: remote $refs are fetched by main on request.
 * Messages: ./shared/spec-host-protocol.
 */
import { SpecHostService } from './spec/index';
import { specHostRequestSchema, type SpecHostEvent } from './shared/spec-host-protocol';

const port = process.parentPort;
const service = new SpecHostService((event: SpecHostEvent) => port.postMessage(event));

port.on('message', (event: Electron.MessageEvent) => {
  const parsed = specHostRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    console.error('api-spec-host: ignoring malformed request');
    return;
  }
  service.handle(parsed.data);
});
