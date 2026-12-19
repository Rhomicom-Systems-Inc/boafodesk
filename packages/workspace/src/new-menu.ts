import {
  BINARY_KIND_ID,
  HTML_PREVIEW_KIND_ID,
  IMAGE_KIND_ID,
  PDF_KIND_ID,
  TREE_KIND_ID,
} from '@boafodesk/contracts';
import { formatAccelerator } from './accelerator';
import { CODE_KIND_ID, MARKDOWN_KIND_ID } from './commands';
import type { WorkbenchController } from './controller';
import type { PopupMenuItem } from './PopupMenu';

/**
 * Kinds without a generic New entry: 'text' only serves tab moves and tests,
 * Markdown and code have dedicated commands, SSH needs a target, Settings has
 * its own action, and viewers only open from files.
 */
const HIDDEN_KINDS = new Set([
  'text',
  MARKDOWN_KIND_ID,
  CODE_KIND_ID,
  'ssh',
  'settings',
  IMAGE_KIND_ID,
  PDF_KIND_ID,
  HTML_PREVIEW_KIND_ID,
  TREE_KIND_ID,
  BINARY_KIND_ID,
]);

/** Kinds that already have explicit command entries in NEW_MENU_GROUPS. */
const COVERED_KINDS = new Set([
  'terminal',
  'ssh-profile',
  'transfer',
  'vnc',
  'api-request',
  'api-spec',
  'dashboard',
  'scanner',
  'net-tools',
]);

interface NewMenuEntry {
  readonly commandId: string;
  readonly labelKey: string;
}

const NEW_MENU_GROUPS: readonly (readonly NewMenuEntry[])[] = [
  [
    { commandId: 'workspace.newMarkdown', labelKey: 'newItem.markdown' },
    { commandId: 'workspace.newCode', labelKey: 'newItem.code' },
  ],
  [
    { commandId: 'terminal.new', labelKey: 'newItem.terminal' },
    { commandId: 'ssh.newProfile', labelKey: 'newItem.sshProfile' },
    { commandId: 'ssh.quickConnect', labelKey: 'newItem.sshQuickConnect' },
    { commandId: 'transfer.newTab', labelKey: 'newItem.transfer' },
    { commandId: 'vnc.newTab', labelKey: 'newItem.vnc' },
  ],
  [
    { commandId: 'apiclient.newRequest', labelKey: 'newItem.apiRequest' },
    { commandId: 'apiclient.newSpec', labelKey: 'newItem.apiSpec' },
  ],
  [
    { commandId: 'speed.openDashboard', labelKey: 'newItem.speed' },
    { commandId: 'netscan.open', labelKey: 'newItem.scanner' },
    { commandId: 'netscan.openNetTools', labelKey: 'newItem.netTools' },
  ],
];

/**
 * Builds the grouped "New" popup menu items shared by the Activity Bar and
 * Tab Bar `+` triggers. `onBeforeRun` runs only when the user picks an item.
 */
export function buildNewMenuItems(
  controller: WorkbenchController,
  onBeforeRun?: () => void,
): PopupMenuItem[] {
  const groups: PopupMenuItem[][] = [];

  for (const entries of NEW_MENU_GROUPS) {
    const groupItems: PopupMenuItem[] = [];
    for (const entry of entries) {
      const command = controller.commands.get(entry.commandId);
      if (!command || !controller.isEnabled(command)) continue;
      groupItems.push({
        key: command.id,
        label: controller.t(entry.labelKey),
        shortcut: command.keybinding
          ? formatAccelerator(command.keybinding, controller.isMac)
          : undefined,
        run: () => {
          onBeforeRun?.();
          void controller.runCommand(command.id).catch(controller.reportError);
        },
      });
    }
    if (groupItems.length > 0) groups.push(groupItems);
  }

  const extraKinds: PopupMenuItem[] = [];
  for (const kind of controller.config.kinds.values()) {
    if (HIDDEN_KINDS.has(kind.id) || COVERED_KINDS.has(kind.id)) continue;
    extraKinds.push({
      key: `kind:${kind.id}`,
      label: controller.t('newTab', { title: controller.kindTitle(kind) }),
      run: () => {
        onBeforeRun?.();
        controller.open(kind.id);
      },
    });
  }
  if (extraKinds.length > 0) groups.push(extraKinds);

  const items: PopupMenuItem[] = [];
  groups.forEach((group, index) => {
    if (index > 0) items.push({ key: `sep-${index}`, separator: true });
    items.push(...group);
  });
  return items;
}
