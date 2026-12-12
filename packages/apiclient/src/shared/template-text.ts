/**
 * Template text syntax, shared by main (which substitutes) and the tabs
 * (which escape text from a spec). `{{name}}` is a variable, `{{secret:name}}`
 * a vault secret, and a backslash right before `{{` makes it literal text:
 * main drops the backslash and keeps the braces. Substitution is a single
 * pass, so a value is never searched for references again.
 */

const NAME = '[A-Za-z_][A-Za-z0-9_.-]{0,63}';

/**
 * Matches an escaped `\{{` or a reference. Group 1 is "secret:" for a secret,
 * group 2 the name. A fresh RegExp per call keeps lastIndex local.
 */
export const templateTokenPattern = (): RegExp =>
  new RegExp(String.raw`\\\{\{|\{\{(secret:)?(${NAME})\}\}`, 'g');

/** Makes text literal in a template: no `{{` in it is read as a reference. */
export function escapeTemplateText(text: string): string {
  return text.replaceAll('{{', '\\{{');
}
