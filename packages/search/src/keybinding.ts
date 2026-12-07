const MAC_SYMBOLS: Readonly<Record<string, string>> = {
  cmdorctrl: '⌘',
  commandorcontrol: '⌘',
  cmd: '⌘',
  command: '⌘',
  ctrl: '⌃',
  control: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
};

const OTHER_NAMES: Readonly<Record<string, string>> = {
  cmdorctrl: 'Ctrl',
  commandorcontrol: 'Ctrl',
  cmd: 'Ctrl',
  command: 'Ctrl',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
};

/** Shows an Electron accelerator the way the platform writes it: "⇧⌘P" on macOS, "Ctrl+Shift+P" elsewhere. */
export function formatKeybinding(accelerator: string, isMac: boolean): string {
  const parts = accelerator.split('+').map((part) => part.trim());
  const shown = parts.map((part) => {
    const key = part.toLowerCase();
    const named = isMac ? MAC_SYMBOLS[key] : OTHER_NAMES[key];
    return named ?? (part.length === 1 ? part.toUpperCase() : part);
  });
  if (!isMac) return shown.join('+');
  // macOS writes modifiers in a fixed order: control, option, shift, command.
  const order = ['⌃', '⌥', '⇧', '⌘'];
  const modifiers = shown.filter((part) => order.includes(part));
  const keys = shown.filter((part) => !order.includes(part));
  modifiers.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return modifiers.join('') + keys.join('');
}

export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
}
