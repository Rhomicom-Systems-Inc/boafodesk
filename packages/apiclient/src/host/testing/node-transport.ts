import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Transport } from '../transport';

/**
 * A transport over node:http and node:https for tests against a local
 * server. It never follows redirects, like the net transport. The app uses
 * the net transport only.
 */
export const nodeTransport: Transport = {
  send: (request, signal) =>
    new Promise((resolve, reject) => {
      const url = new URL(request.url);
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const headers: Record<string, string> = {};
      for (const [name, value] of request.headers) headers[name] = value;
      const req = send(
        url,
        { method: request.method, headers, signal, agent: false },
        (res: IncomingMessage) => {
          const raw = res.rawHeaders;
          const pairs: Array<[string, string]> = [];
          for (let i = 0; i + 1 < raw.length; i += 2)
            pairs.push([raw[i] as string, raw[i + 1] as string]);
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? '',
            headers: pairs,
            body: res,
            discard: () => res.destroy(),
          });
        },
      );
      req.on('error', reject);
      if (request.body !== null) req.write(request.body);
      req.end();
    }),
};
