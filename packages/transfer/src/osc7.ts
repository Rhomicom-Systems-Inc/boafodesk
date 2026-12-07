/**
 * One line of shell that makes bash and zsh report their folder to the
 * terminal (OSC 7) before every prompt. It prints no text: the only output is
 * the escape sequence, which a terminal does not draw. Running it twice
 * changes nothing, because it checks for its own hook before adding it.
 *
 * The folder is percent-encoded for "%" only. Spaces and other characters stay
 * as they are, which the reader of the sequence accepts.
 */
const OSC7_SNIPPET = [
  `__kd_osc7() { printf '\\033]7;file://%s%s\\033\\\\' "\${HOSTNAME:-localhost}" "\${PWD//\\%/%25}"; }`,
  `if [ -n "\${ZSH_VERSION:-}" ]; then case " \${precmd_functions[*]} " in *" __kd_osc7 "*) ;; *) precmd_functions+=(__kd_osc7) ;; esac`,
  `elif [ -n "\${BASH_VERSION:-}" ]; then case "\${PROMPT_COMMAND:-}" in *__kd_osc7*) ;; *) PROMPT_COMMAND="__kd_osc7\${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;; esac`,
  `fi`,
  `__kd_osc7`,
].join('; ');

/**
 * The text to type into a remote shell to turn on folder tracking. The leading
 * space keeps the line out of the history of shells that skip such lines.
 */
export function folderTrackingCommand(): string {
  return ` ${OSC7_SNIPPET}\n`;
}
