import SpeedTest from '@cloudflare/speedtest';
import ndt7 from './ndt7-lib';
import { downloadWorkerUrl, uploadWorkerUrl } from './ndt7-workers';
import type { RunnerBridge } from './bridge';
import { cloudflarePublicIp, createCloudflareProvider } from './providers/cloudflare';
import { createLibreSpeedProvider } from './providers/librespeed';
import { createMlabProvider } from './providers/mlab';
import type { SpeedProvider } from './providers/types';
import { serveRunner, type RunRequest } from './serve';

export * from './protocol';
export { RUNNER_PORT_MESSAGE, windowPortBridge, type RunnerBridge } from './bridge';

function createProvider(request: RunRequest): SpeedProvider {
  switch (request.provider) {
    case 'cloudflare':
      return createCloudflareProvider(
        (config) => new SpeedTest(config),
        request.recordPublicIp
          ? (signal) => cloudflarePublicIp((input, init) => fetch(input, init), signal)
          : undefined,
      );
    case 'mlab':
      return createMlabProvider({
        lib: ndt7,
        downloadWorkerUrl,
        uploadWorkerUrl,
        recordPublicIp: request.recordPublicIp === true,
      });
    case 'librespeed':
      return createLibreSpeedProvider(request.libreSpeedUrl, {
        fetch: (input, init) => fetch(input, init),
        now: () => performance.now(),
        randomBytes: (target) => crypto.getRandomValues(target),
        recordPublicIp: request.recordPublicIp === true,
      });
  }
}

/** Entry of the hidden test page. Answers run and cancel requests on the port. */
export function startRunner(bridge: RunnerBridge): void {
  void bridge.port().then((port) => serveRunner(port, createProvider));
}
