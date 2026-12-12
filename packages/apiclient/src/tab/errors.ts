import type { ApiError } from '@boafodesk/contracts';
import type { Translate } from './dom';

/**
 * The message for an error code. Every code has its own text. The values
 * come from main already redacted. They are shown as text only.
 */
export function errorText(error: ApiError, t: Translate): string {
  switch (error.code) {
    case 'cert-invalid':
      return t('error.cert-invalid', { hostname: error.hostname, reason: error.reason });
    case 'redirect-needs-confirmation':
      return t('error.redirect-needs-confirmation', {
        status: error.status,
        from: error.fromOrigin,
        to: error.toOrigin,
      });
    case 'too-many-redirects':
      return t('error.too-many-redirects', { limit: error.limit });
    case 'secret-origin-denied':
      return t('error.secret-origin-denied', { name: error.secretName, origin: error.origin });
    case 'unresolved-variable':
      if (error.vaultLocked) return t('error.unresolved-vault-locked', { name: error.name });
      return t(error.secret ? 'error.unresolved-secret' : 'error.unresolved-variable', {
        name: error.name,
      });
    case 'forbidden-header':
      return t(error.reason === 'invalid' ? 'error.header-invalid' : 'error.header-forbidden', {
        name: error.name,
      });
    case 'too-large':
      return t(error.what === 'headers' ? 'error.too-large-headers' : 'error.too-large-body', {
        limit: error.limit,
      });
    case 'cancelled':
      return t('error.cancelled');
    case 'timeout':
      return t('error.timeout', { seconds: Math.round(error.afterMs / 1000) });
    case 'network':
      return t('error.network', { message: error.message });
    case 'invalid-url':
      return t('error.invalid-url', { message: error.message });
    case 'spec-needs-consent':
      return t('error.spec-needs-consent', { origins: error.origins.join(', ') });
    case 'spec-too-large':
      return t(`error.spec-too-large.${error.what}`, { limit: error.limit });
    case 'spec-timeout':
      return t('error.spec-timeout', { seconds: Math.round(error.afterMs / 1000) });
    case 'parse-error':
      return error.line === null
        ? t('error.parse-error', { message: error.message })
        : t('error.parse-error-line', { message: error.message, line: error.line });
  }
}
