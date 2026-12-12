import { net } from 'electron';
import { ChunkQueue } from './chunk-queue';
import type { Transport, TransportRequest, TransportResponse } from './transport';

/**
 * The real transport: Electron's net in the api-host utility process, which
 * main forked with the `api-client` session, so main's certificate check
 * and the system proxy apply. Redirects are never followed here (manual
 * mode reports them and cancels), no credentials, no session cookies, no
 * HTTP cache. Sign-in prompts (login events) are refused.
 */
export const netTransport: Transport = {
  send: (request, signal) => sendWithNet(request, signal),
};

function sendWithNet(request: TransportRequest, signal: AbortSignal): Promise<TransportResponse> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const req = net.request({
      method: request.method,
      url: request.url,
      redirect: 'manual',
      credentials: 'omit',
      useSessionCookies: false,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    let settled = false;
    let body: ChunkQueue | null = null;
    const discard = (): void => {
      body?.fail(new Error('aborted'));
      req.abort();
    };
    const onAbort = (): void => {
      if (!settled) {
        settled = true;
        reject(new Error('aborted'));
      }
      discard();
    };
    // Kept until the signal aborts or is dropped with its job. The request's
    // 'close' is no end point: it fires once the upload is written, before
    // the response, and a cancel after it must still abort the request.
    signal.addEventListener('abort', onAbort, { once: true });

    req.on('login', (_info, callback) => callback());
    req.on('redirect', (status, _method, _url, headers) => {
      if (settled) return;
      settled = true;
      const empty = new ChunkQueue({ pause: () => undefined, resume: () => undefined });
      empty.end();
      resolve({
        status,
        statusText: '',
        headers: Object.entries(headers).flatMap(([name, values]) =>
          values.map((value): [string, string] => [name, value]),
        ),
        body: empty,
        discard: () => req.abort(),
      });
      req.abort();
    });
    req.on('response', (res) => {
      if (settled) return;
      settled = true;
      // At run time IncomingMessage is a Readable; its typings omit pause and resume.
      const flow = res as unknown as { pause(): void; resume(): void };
      const queue = new ChunkQueue(flow);
      body = queue;
      res.on('data', (chunk: Buffer) => queue.push(chunk));
      res.on('end', () => queue.end());
      res.on('aborted', () => queue.fail(new Error('net::ERR_ABORTED')));
      res.on('error', (error: Error) => queue.fail(error));
      resolve({
        status: res.statusCode,
        statusText: res.statusMessage,
        headers: pairs(res.rawHeaders),
        body: queue,
        discard,
      });
    });
    req.on('error', (error: Error) => {
      if (!settled) {
        settled = true;
        reject(error);
        return;
      }
      body?.fail(error);
    });

    try {
      for (const [name, value] of combine(request.headers)) req.setHeader(name, value);
      if (request.body !== null) req.write(request.body, 'utf8');
      req.end();
    } catch (error) {
      settled = true;
      req.abort();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Header pairs from Node-style raw headers: name, value, name, value. */
function pairs(raw: readonly string[]): Array<[string, string]> {
  const result: Array<[string, string]> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) result.push([raw[i] as string, raw[i + 1] as string]);
  return result;
}

/** net keeps one value per header name, so repeated names are joined as HTTP allows. */
function combine(headers: TransportRequest['headers']): Map<string, string> {
  const combined = new Map<string, string>();
  const names = new Map<string, string>();
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    const existing = combined.get(key);
    const separator = key === 'cookie' ? '; ' : ', ';
    combined.set(key, existing === undefined ? value : `${existing}${separator}${value}`);
    if (!names.has(key)) names.set(key, name);
  }
  return new Map([...combined].map(([key, value]) => [names.get(key) as string, value]));
}
