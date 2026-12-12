import type { Resolved } from './resolve';

/**
 * Removes secret values from strings main builds or passes on from api-host:
 * the final URL, the redirect chain and error messages. Each secret is
 * matched raw, percent-encoded (either hex case, and as a form value) and in
 * base64, and a Basic password also inside the encoded "user:password".
 * Response bodies and headers are not redacted.
 */
export class Redactor {
  /** Longest form first, so a short form never cuts into a longer one. */
  private readonly forms: { form: string; replacement: string }[];

  constructor(resolved: Pick<Resolved, 'secrets' | 'basic'>) {
    const forms = new Map<string, string>();
    const add = (form: string, name: string): void => {
      if (form !== '' && !forms.has(form)) forms.set(form, `<secret:${name}>`);
    };
    for (const secret of resolved.secrets) {
      const encoded = encodeURIComponent(secret.value);
      add(secret.value, secret.name);
      add(encoded, secret.name);
      add(
        encoded.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()),
        secret.name,
      );
      add(new URLSearchParams({ v: secret.value }).toString().slice(2), secret.name);
      add(Buffer.from(secret.value, 'utf8').toString('base64'), secret.name);
    }
    if (resolved.basic) {
      const pair = `${resolved.basic.username}:${resolved.basic.password.value}`;
      add(Buffer.from(pair, 'utf8').toString('base64'), resolved.basic.password.name);
    }
    this.forms = [...forms.entries()]
      .map(([form, replacement]) => ({ form, replacement }))
      .sort((a, b) => b.form.length - a.form.length);
  }

  text(value: string): string {
    let result = value;
    for (const { form, replacement } of this.forms) result = result.split(form).join(replacement);
    return result;
  }

  /** A copy of `value` with every string in it redacted, keys left alone. */
  deep<T>(value: T): T {
    if (typeof value === 'string') return this.text(value) as T;
    if (Array.isArray(value)) return value.map((item: unknown) => this.deep(item)) as T;
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, this.deep(item as unknown)]),
      ) as T;
    }
    return value;
  }
}
