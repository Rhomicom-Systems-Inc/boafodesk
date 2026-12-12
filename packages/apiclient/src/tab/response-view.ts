import {
  API_JSON_FORMAT_MAX_CHARS,
  type ApiResponseSummary,
  type BoafodeskApi,
} from '@boafodesk/contracts';
import { button, el, errorMessage, formatBytes, type Translate } from './dom';
import { prettyJson } from './json-format';

/** What the response view needs from a read-only text view. */
export interface BodyView {
  setText(text: string, fileName: string | null): void;
  destroy(): void;
}

export type BodyViewFactory = (
  parent: HTMLElement,
  options: { text: string; fileName: string | null; ariaLabel: string },
) => BodyView;

export interface ResponseViewOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  readonly createBodyView: BodyViewFactory;
}

function statusClass(status: number): string {
  if (status >= 500) return 'kd-api-status-error';
  if (status >= 400) return 'kd-api-status-warn';
  return 'kd-api-status-ok';
}

/**
 * Shows one response: status, time, size, headers, redirects and body. The
 * body is text in a read-only view, never HTML. A spooled or binary body shows
 * its size and Save as. The spool file is released when the response is
 * replaced, cleared or the view is disposed.
 */
export class ResponseView {
  readonly element = el('section', { class: 'kd-api-section kd-card', hidden: '' });
  private spoolId: string | null = null;
  private bodyView: BodyView | null = null;

  constructor(private readonly options: ResponseViewOptions) {}

  /** Shows a response. The previous one's spool file is released first. */
  show(response: ApiResponseSummary): void {
    this.clear();
    const { t } = this.options;
    this.element.hidden = false;
    const header = el(
      'div',
      { class: 'kd-api-response-head' },
      el(
        'span',
        { class: `kd-badge ${statusClass(response.status)}` },
        `${response.status} ${response.statusText}`.trim(),
      ),
      el('span', {}, t('responseTime', { ms: Math.round(response.timeMs) })),
      el('span', {}, this.sizeText(response)),
      response.contentType !== null ? el('span', {}, response.contentType) : '',
    );
    const parts: Node[] = [el('h3', {}, t('responseHeading')), header];
    parts.push(el('p', { class: 'kd-api-wrap' }, t('finalUrl', { url: response.finalUrl })));
    if (response.redirects.length > 0) {
      parts.push(
        el('h4', {}, t('redirectChain')),
        el(
          'ol',
          { class: 'kd-api-redirects' },
          ...response.redirects.map((hop) =>
            el(
              'li',
              { class: 'kd-api-wrap' },
              t('redirectHop', { status: hop.status, url: hop.url }),
            ),
          ),
        ),
      );
    }
    parts.push(
      el(
        'details',
        { class: 'kd-api-headers' },
        el('summary', {}, t('responseHeaders', { count: response.headers.length })),
        el(
          'table',
          { class: 'kd-api-table' },
          ...response.headers.map((header) =>
            el(
              'tr',
              {},
              el('th', { scope: 'row' }, header.name),
              el('td', { class: 'kd-api-wrap' }, header.value),
            ),
          ),
        ),
      ),
      this.bodySection(response),
    );
    this.element.replaceChildren(...parts);
  }

  /** Empties the view and releases the spool file it showed. */
  clear(): void {
    this.bodyView?.destroy();
    this.bodyView = null;
    this.element.replaceChildren();
    this.element.hidden = true;
    const spoolId = this.spoolId;
    this.spoolId = null;
    if (spoolId !== null) void this.release(spoolId);
  }

  dispose(): void {
    this.clear();
  }

  /** The spool file of the response on show, or null. */
  currentSpoolId(): string | null {
    return this.spoolId;
  }

  private sizeText(response: ApiResponseSummary): string {
    const { t } = this.options;
    return response.contentLength !== null && response.contentLength !== response.decodedBytes
      ? t('responseSizeBoth', {
          size: formatBytes(response.decodedBytes),
          sent: formatBytes(response.contentLength),
        })
      : t('responseSize', { size: formatBytes(response.decodedBytes) });
  }

  private bodySection(response: ApiResponseSummary): HTMLElement {
    const { t } = this.options;
    const body = response.body;
    const section = el('div', { class: 'kd-api-body-section' }, el('h4', {}, t('responseBody')));
    if (body.kind === 'empty') {
      section.append(el('p', { class: 'kd-api-muted' }, t('bodyEmpty')));
    } else if (body.kind === 'text') {
      const isJson =
        /json/i.test(response.contentType ?? '') || /^\s*[{[]/.test(body.text.slice(0, 64));
      const pretty =
        isJson && body.text.length <= API_JSON_FORMAT_MAX_CHARS ? prettyJson(body.text) : null;
      const host = el('div', { class: 'kd-api-body' });
      section.append(host);
      this.bodyView = this.options.createBodyView(host, {
        text: pretty ?? body.text,
        fileName: pretty !== null ? 'body.json' : null,
        ariaLabel: t('responseBodyLabel'),
      });
    } else {
      this.spoolId = body.spoolId;
      const result = el('p', { class: 'kd-api-muted', role: 'status' });
      const saveAs = button(t('saveAs'), () => void this.saveAs(body.spoolId, result));
      section.append(
        el(
          'p',
          {},
          t(body.kind === 'binary' ? 'bodyBinary' : 'bodySpooled', {
            size: formatBytes(body.bytes),
          }),
        ),
        saveAs,
        result,
      );
    }
    return section;
  }

  private async saveAs(spoolId: string, result: HTMLElement): Promise<void> {
    const { t } = this.options;
    try {
      const saved = await this.options.api.invoke('api:spool:saveAs', { spoolId });
      result.textContent = saved.path !== null ? t('savedTo', { path: saved.path }) : '';
    } catch (error) {
      result.textContent = t('saveAsFailed', { message: errorMessage(error) });
    }
  }

  private async release(spoolId: string): Promise<void> {
    try {
      await this.options.api.invoke('api:spool:release', { spoolId });
    } catch {
      // Main deletes spool files when the tab closes and on quit, so a failed release is not shown.
    }
  }
}
