import type { SpeedProviderId } from '@boafodesk/contracts';

export interface RunnerNetworkRule {
  /** The test page's own URL. Its scheme and host are allowed. */
  readonly page: string;
  readonly provider: SpeedProviderId;
  /** The LibreSpeed server's base URL, when the provider is "librespeed". */
  readonly libreSpeedUrl?: string;
}

const CLOUDFLARE_HOST = 'speed.cloudflare.com';
const MLAB_LOCATE_HOST = 'locate.measurementlab.net';
const MLAB_SERVER_SUFFIX = '.measurement-lab.org';

function isPageUrl(rawPage: string, url: URL): boolean {
  let page: URL;
  try {
    page = new URL(rawPage);
  } catch {
    return false;
  }
  if (page.host === '') return false;
  // In dev the page's scripts come over http and its reload socket over ws.
  const scheme =
    url.protocol === 'ws:' ? 'http:' : url.protocol === 'wss:' ? 'https:' : url.protocol;
  return scheme === page.protocol && url.host === page.host;
}

function isProviderUrl(rule: RunnerNetworkRule, url: URL): boolean {
  switch (rule.provider) {
    case 'cloudflare':
      return url.protocol === 'https:' && url.host === CLOUDFLARE_HOST;
    case 'mlab':
      if (url.protocol === 'https:' && url.host === MLAB_LOCATE_HOST) return true;
      return (
        (url.protocol === 'wss:' || url.protocol === 'https:') &&
        url.hostname.endsWith(MLAB_SERVER_SUFFIX) &&
        url.hostname.length > MLAB_SERVER_SUFFIX.length
      );
    case 'librespeed': {
      if (!rule.libreSpeedUrl) return false;
      let base: URL;
      try {
        base = new URL(rule.libreSpeedUrl);
      } catch {
        return false;
      }
      if (base.protocol !== 'http:' && base.protocol !== 'https:') return false;
      return url.origin === base.origin;
    }
  }
}

/**
 * The network allow-list of the test page's session: the page's own files and
 * the hosts the chosen provider needs. Everything else is cancelled.
 */
export function isRunnerUrlAllowed(rule: RunnerNetworkRule, rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  // User names in URLs are a common way to disguise the real host.
  if (url.username !== '' || url.password !== '') return false;
  return isPageUrl(rule.page, url) || isProviderUrl(rule, url);
}
