import { z } from 'zod';
import {
  API_HISTORY_MAX,
  API_REDIRECT_MAX,
  API_SPEC_REF_DOCS_MAX,
  apiCollectionIdSchema,
  apiCollectionSchema,
  apiCollectionSummarySchema,
  apiEnvironmentsFileSchema,
  apiErrorSchema,
  apiHistoryEntrySchema,
  apiOriginSchema,
  apiRequestIdSchema,
  apiRequestSlugSchema,
  apiRequestTemplateSchema,
  apiScopeSchema,
  apiSecretInfoSchema,
  apiSecretNameSchema,
  apiSendResultSchema,
  apiSpecResultSchema,
  apiSpoolIdSchema,
  apiTokenFindingSchema,
} from './apiclient';
import { appearanceStateSchema } from './appearance';
import {
  binarySearchEventSchema,
  binarySearchIdSchema,
  binarySearchStartSchema,
  bytesReadRequestSchema,
  bytesReadResultSchema,
  pdfAssetRequestSchema,
  pdfAssetResultSchema,
  pdfReadRequestSchema,
  pdfReadResultSchema,
  previewBlockedNavigationSchema,
  previewOpenRequestSchema,
  previewOpenResultSchema,
} from './viewers';
import { contextMenuItemSpecSchema } from './context-menu';
import { eolSchema } from './document';
import type { SettingDefinition } from './register';
import {
  activeForwardSchema,
  connectionIdSchema,
  forwardSpecSchema,
  hostKeyMismatchSchema,
  profileIdSchema,
  remoteEntrySchema,
  shellInfoSchema,
  sshConnectionStateSchema,
  sshProfileSchema,
  sshPromptAnswerSchema,
  sshPromptSchema,
  sshTargetSchema,
  transferProgressSchema,
  vaultStatusSchema,
} from './remote';
import {
  ftpPromptAnswerSchema,
  ftpPromptSchema,
  ftpTargetSchema,
  importResultSchema,
  importSourceSchema,
  queueActionSchema,
  remoteEditStateSchema,
  transferDirectionSchema,
  transferJobSchema,
  transferSiteSchema,
} from './transfer';
import {
  localSubnetSchema,
  ouiStatusSchema,
  savedScanIdSchema,
  savedScanSchema,
  savedScanSummarySchema,
  scanDiffSchema,
  scanHostSchema,
  scanIdSchema,
  scanRequestSchema,
  scanSourceSchema,
  scanStatusSchema,
  scanTargetTextSchema,
  targetCheckSchema,
  wakeRequestSchema,
} from './scanner';
import {
  netToolEventSchema,
  netToolJobSchema,
  netToolRunIdSchema,
  netToolsCapabilitiesSchema,
} from './nettools';
import {
  forwardLinkSchema,
  LINK_ADDRESS_MAX,
  linkKindSchema,
  linkResolutionSchema,
  MAX_RECENT_ADDRESSES,
  recentAddressSchema,
} from './links';
import {
  vncPromptAnswerSchema,
  vncPromptSchema,
  vncProfileSchema,
  vncSessionIdSchema,
  vncSessionOptionsSchema,
  vncCloseReasonSchema,
  vncSessionStateSchema,
  vncTargetSchema,
  vncTunnelSchema,
  VNC_CLIPBOARD_MAX,
} from './vnc';
import {
  historyQuerySchema,
  liveSampleSchema,
  meteredModeSchema,
  networkIdSchema,
  schedulerStatusSchema,
  speedHistorySchema,
  speedNetworkSchema,
  speedProviderIdSchema,
  speedProviderInfoSchema,
  speedResultSchema,
  speedTestStatusSchema,
} from './speed';

/**
 * Every IPC channel between a renderer and main is declared here, with a zod
 * schema for each direction. Main validates every request against its schema
 * and checks the sender frame before calling a handler. Renderers never see
 * a channel that is not listed here.
 */

const windowId = z.number().int().nonnegative();
const tabId = z.string().min(1).max(128);
const sessionId = z.string().min(1).max(128);
const absPath = z.string().min(1).max(4096);
const searchId = z.string().min(1).max(128);

/** Longest text a renderer may ask main to write on the clipboard, in characters. */
export const CLIPBOARD_WRITE_MAX = 4 * 1024 * 1024;

export const serializedTabSchema = z.object({
  id: tabId,
  kind: z.string().min(1).max(64),
  /** The title the tab kind set. */
  title: z.string().max(512),
  /** A name the user gave the tab. Shown instead of `title` while set. */
  customTitle: z.string().min(1).max(512).optional(),
  /** The next file opened from the file tree takes this tab's place. */
  preview: z.boolean().optional(),
  state: z.unknown(),
});
export type SerializedTab = z.infer<typeof serializedTabSchema>;

export const fileStatSchema = z.object({
  size: z.number().nonnegative(),
  mtimeMs: z.number(),
  isFile: z.boolean(),
  isDirectory: z.boolean(),
  /**
   * M5.16: a regular file whose first 8 KB hold a NUL byte, unless it starts
   * with a UTF-16 byte order mark (the text decoder's rule). Main always sets
   * it for files. Optional so older callers and test doubles stay valid.
   */
  looksBinary: z.boolean().optional(),
});
export type FileStat = z.infer<typeof fileStatSchema>;

export const folderEntrySchema = z.object({
  name: z.string(),
  isDirectory: z.boolean(),
});
export type FolderEntry = z.infer<typeof folderEntrySchema>;

/** Saved layout of one window: dockview's own JSON plus the tabs in it. */
export const windowSessionSchema = z.object({
  layout: z.unknown(),
  tabs: z.array(serializedTabSchema).max(500),
  activeTabId: z.string().max(128).nullable(),
  /** Sidebar view shown, or null when the sidebar is hidden. */
  sidebarView: z.string().max(64).nullable(),
  sidebarWidth: z.number().int().min(0).max(4000).optional(),
  /** Count of tabs with unsaved changes, so main can warn before a window closes. */
  dirtyTabs: z.number().int().nonnegative(),
});
export type WindowSession = z.infer<typeof windowSessionSchema>;

export const textSearchQuerySchema = z.object({
  pattern: z.string().min(1).max(1000),
  isRegex: z.boolean(),
  caseSensitive: z.boolean(),
  wholeWord: z.boolean(),
  /** Glob patterns relative to each project folder, e.g. "src/**". Empty means all files. */
  include: z.array(z.string().max(500)).max(50),
  exclude: z.array(z.string().max(500)).max(50),
  /** Folders to search. Each must be an open project folder or inside one. */
  roots: z.array(absPath).min(1).max(50),
});
export type TextSearchQuery = z.infer<typeof textSearchQuerySchema>;

/** Why a file was left out of a search or a replace. */
export const skippedFileSchema = z.object({
  path: absPath,
  reason: z.enum(['timeout', 'changed', 'unsaved', 'notText']),
});
export type SkippedFile = z.infer<typeof skippedFileSchema>;

export const textMatchSchema = z.object({
  /** 1-based. */
  line: z.number().int().positive(),
  /** 1-based, in UTF-16 code units. */
  column: z.number().int().positive(),
  length: z.number().int().nonnegative(),
  /** The line's text, cut to at most 500 characters around the match. */
  preview: z.string(),
  /** Where the match starts inside preview, 0-based. */
  previewOffset: z.number().int().nonnegative(),
});
export type TextMatch = z.infer<typeof textMatchSchema>;

export const exportFormatSchema = z.enum(['html', 'pdf', 'docx', 'epub']);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

export const updateStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('idle') }),
  z.object({ state: z.literal('checking') }),
  z.object({ state: z.literal('none') }),
  z.object({
    state: z.literal('available'),
    version: z.string(),
    downloadUrl: z.string().url().optional(),
  }),
  z.object({ state: z.literal('downloading'), percent: z.number().min(0).max(100) }),
  z.object({ state: z.literal('ready'), version: z.string() }),
  z.object({ state: z.literal('error'), message: z.string() }),
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

/** Background update checks. A check the user asks for runs either way. */
export const UPDATES_ENABLED_KEY = 'updates.enabled';
export const updatesEnabledSetting: SettingDefinition<boolean> = {
  key: UPDATES_ENABLED_KEY,
  titleKey: 'settings:updatesAuto',
  schema: z.boolean(),
  defaultValue: true,
};

/** Remember recently opened files (0.8.5). Turning it off clears the list. */
export const RECENT_FILES_ENABLED_KEY = 'files.recentEnabled';
export const recentFilesEnabledSetting: SettingDefinition<boolean> = {
  key: RECENT_FILES_ENABLED_KEY,
  titleKey: 'settings:recentFiles',
  schema: z.boolean(),
  defaultValue: true,
};

/** Most entries the recently opened list keeps. */
export const MAX_RECENT_FILES = 15;

export const recentFileSchema = z.object({
  /** Stable while the file stays in the list. Menus open entries by id, never by path. */
  id: z.string().min(1).max(64),
  path: absPath,
  name: z.string().max(4096),
});
export type RecentFile = z.infer<typeof recentFileSchema>;

/** Renderer commands the application menu in main may run in a window. */
export const MENU_COMMAND_IDS = [
  'updater.check',
  'settings.open',
  'workspace.newMarkdown',
  'workspace.newCode',
  'workspace.openFile',
  'workspace.addProjectFolder',
  'workspace.save',
  'workspace.saveAs',
  'workspace.saveAll',
  'workspace.closeTab',
  'workspace.connectTo',
  'terminal.new',
  'ssh.newProfile',
  'ssh.quickConnect',
  'transfer.newTab',
  'vnc.newTab',
  'apiclient.newRequest',
  'apiclient.newSpec',
  'speed.openDashboard',
  'netscan.open',
  'netscan.openNetTools',
] as const;
export type MenuCommandId = (typeof MENU_COMMAND_IDS)[number];

/** Request/response channels, called with `invoke` from a renderer. */
export const invokeChannels = {
  'app:info': {
    request: z.void(),
    response: z.object({
      name: z.string(),
      version: z.string(),
      platform: z.string(),
      arch: z.string(),
      locale: z.string(),
    }),
  },
  'window:create': {
    request: z.object({ tabs: z.array(serializedTabSchema).max(100).optional() }),
    response: z.object({ windowId }),
  },
  'window:list': {
    request: z.void(),
    response: z.array(z.object({ windowId, title: z.string() })),
  },
  /** Move a tab to another window (or a new one when targetWindowId is absent). */
  /** Sent once by a renderer after it subscribes to tab:adopt. Tabs sent to it before then are queued. */
  'window:ready': {
    request: z.void(),
    response: z.void(),
  },
  'tab:transfer': {
    request: z.object({ tab: serializedTabSchema, targetWindowId: windowId.optional() }),
    response: z.object({ windowId }),
  },
  /** Unsaved buffers live in main so they survive tab moves and renderer crashes. */
  'buffer:get': {
    request: z.object({ bufferId: z.string().min(1).max(128) }),
    response: z.object({ text: z.string(), dirty: z.boolean() }).nullable(),
  },
  'buffer:set': {
    request: z.object({
      bufferId: z.string().min(1).max(128),
      text: z.string().max(64 * 1024 * 1024),
      dirty: z.boolean(),
    }),
    response: z.void(),
  },
  /** Frees a buffer when its tab is closed. Not called when a tab moves. */
  'buffer:delete': {
    request: z.object({ bufferId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  /**
   * Starts a local shell. With restoreId, main looks up what it saved for that
   * terminal on the last quit (folder and scrollback), starts the shell in that
   * folder, returns the old scrollback once and deletes the saved copy.
   */
  'pty:spawn': {
    request: z.object({
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
      cwd: z.string().max(4096).optional(),
      /** An id from pty:shells. Absent or unknown means the default shell. */
      shellId: z.string().min(1).max(256).optional(),
      /** Stable id of the terminal tab, kept across restarts. Main saves folder and scrollback under it on quit. */
      restoreId: z.string().min(1).max(128).optional(),
    }),
    response: z.object({
      sessionId,
      restored: z.object({ scrollback: z.string(), cwd: z.string() }).nullable(),
    }),
  },
  /** Shells found on this machine: the default, zsh, bash, PowerShell, WSL distributions. */
  'pty:shells': {
    request: z.void(),
    response: z.array(shellInfoSchema),
  },
  /** Attach a renderer to a live pty session, e.g. after a tab moved windows. */
  'pty:attach': {
    request: z.object({ sessionId }),
    response: z.object({ scrollback: z.string() }).nullable(),
  },
  'pty:write': {
    request: z.object({ sessionId, data: z.string().max(1024 * 1024) }),
    response: z.void(),
  },
  'pty:resize': {
    request: z.object({
      sessionId,
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
    }),
    response: z.void(),
  },
  'pty:kill': {
    request: z.object({ sessionId }),
    response: z.void(),
  },
  // ---- Session restore and hot exit (packages/workspace) ----

  /** The saved session for the sender's window, or null for a fresh window. */
  'session:get': {
    request: z.void(),
    response: windowSessionSchema.nullable(),
  },
  /** Replaces the sender window's saved session. Main writes the file debounced and on quit. */
  'session:update': {
    request: windowSessionSchema,
    response: z.void(),
  },
  /** Native message box, attached to the sender's window. Resolves with the index of the button pressed. */
  'dialog:message': {
    request: z.object({
      type: z.enum(['none', 'info', 'warning', 'error', 'question']),
      message: z.string().max(2000),
      detail: z.string().max(4000).optional(),
      buttons: z.array(z.string().max(100)).min(1).max(5),
      defaultId: z.number().int().nonnegative().optional(),
      cancelId: z.number().int().nonnegative().optional(),
    }),
    response: z.object({ response: z.number().int().nonnegative() }),
  },
  'settings:getAll': {
    request: z.void(),
    response: z.record(z.string(), z.unknown()),
  },
  /** Validated against the registered setting's schema in main. */
  'settings:set': {
    request: z.object({ key: z.string().min(1).max(200), value: z.unknown() }),
    response: z.void(),
  },

  // ---- Files and folders (packages/files). Every path must pass PathAccess. ----

  'dialog:openFiles': {
    request: z.object({ filter: z.enum(['any', 'markdown']).optional() }),
    response: z.object({ paths: z.array(absPath) }),
  },
  'dialog:saveAs': {
    request: z.object({
      defaultPath: absPath.optional(),
      filter: z.enum(['any', 'markdown', 'html', 'pdf', 'docx', 'epub']).optional(),
    }),
    response: z.object({ path: absPath.nullable() }),
  },
  /** Only for the preload: it turns dropped File objects into paths. Renderers cannot call it. */
  'file:grantDropped': {
    request: z.object({ paths: z.array(absPath).max(1000) }),
    response: z.void(),
  },
  'file:stat': {
    request: z.object({ path: absPath }),
    response: fileStatSchema.nullable(),
  },
  /**
   * Reads a text file. Detects encoding and BOM, returns text with LF line
   * endings. From M5.16 a file that looks binary (see FileStat.looksBinary)
   * is not read past its first 8 KB and comes back as `{ reason: 'binary' }`
   * instead of an error, so a text tab can offer Open in binary view.
   */
  'file:read': {
    request: z.object({ path: absPath }),
    response: z.union([
      z.object({
        text: z.string(),
        encoding: z.string(),
        bom: z.boolean(),
        eol: eolSchema,
        mtimeMs: z.number(),
        size: z.number(),
      }),
      z.object({ reason: z.literal('binary'), mtimeMs: z.number(), size: z.number() }),
    ]),
  },
  /**
   * Writes a text file atomically. `text` uses LF and is converted to `eol`.
   * With expectedMtimeMs set, refuses if the file changed on disk since.
   */
  'file:write': {
    request: z.object({
      path: absPath,
      text: z.string().max(512 * 1024 * 1024),
      encoding: z.string().min(1).max(64),
      bom: z.boolean(),
      eol: eolSchema,
      expectedMtimeMs: z.number().nullable(),
    }),
    response: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), mtimeMs: z.number(), size: z.number() }),
      z.object({ ok: z.literal(false), reason: z.enum(['changed-on-disk', 'unencodable']) }),
    ]),
  },
  /** Starts sending file:changed for `path` to the sender's window. */
  'file:watch': {
    request: z.object({ path: absPath }),
    response: z.void(),
  },
  'file:unwatch': {
    request: z.object({ path: absPath }),
    response: z.void(),
  },
  /**
   * Saves pasted or dropped image bytes next to a document, in an "assets"
   * folder. Returns the path relative to the document, with forward slashes.
   */
  'file:writeAsset': {
    request: z.object({
      documentPath: absPath,
      fileName: z.string().min(1).max(255),
      data: z.instanceof(Uint8Array),
    }),
    response: z.object({ relativePath: z.string() }),
  },
  /** One level of a folder, sorted: folders first, then by name. */
  'folder:list': {
    request: z.object({ path: absPath }),
    response: z.array(folderEntrySchema),
  },
  'project:list': {
    request: z.void(),
    response: z.array(absPath),
  },
  /** Shows a granted file or folder in Finder or the file manager. */
  'file:reveal': {
    request: z.object({ path: absPath }),
    response: z.void(),
  },
  /** The recently opened files, newest first. Empty when the list is turned off. */
  'recent:list': {
    request: z.void(),
    response: z.array(recentFileSchema).max(MAX_RECENT_FILES),
  },
  /**
   * Grants access to a recently opened file and returns its path, by entry id.
   * Null for an unknown id or a file that has gone, which is taken off the list.
   */
  'recent:open': {
    request: z.object({ id: z.string().min(1).max(64) }),
    response: z.object({ path: absPath.nullable() }),
  },
  /**
   * Tells main a file opened in a tab. Main adds it to the list only when the
   * user picked it this session (open dialog, drop, the OS or the list
   * itself), so page script cannot add a path.
   */
  'recent:opened': {
    request: z.object({ path: absPath }),
    response: z.void(),
  },
  'recent:clear': {
    request: z.void(),
    response: z.void(),
  },
  /**
   * Parses an address (M5.10) and matches it to a saved session in main. The
   * request holds only the text: the renderer never names a saved session,
   * and extra keys are refused. `remember` adds it to the Connect to recent
   * list (Connect to only).
   */
  'link:resolve': {
    request: z
      .object({
        text: z.string().min(1).max(LINK_ADDRESS_MAX),
        kind: linkKindSchema.optional(),
        remember: z.boolean(),
      })
      .strict(),
    response: linkResolutionSchema,
  },
  /** The Connect to recent addresses, newest first. Empty when the list is turned off. */
  'link:recent:list': {
    request: z.void(),
    response: z.array(recentAddressSchema).max(MAX_RECENT_ADDRESSES),
  },
  'link:recent:clear': {
    request: z.void(),
    response: z.void(),
  },
  /** Asks for a folder and adds it as a project folder. */
  'project:add': {
    request: z.void(),
    response: z.object({ path: absPath.nullable() }),
  },
  'project:remove': {
    request: z.object({ path: absPath }),
    response: z.void(),
  },
  /** Lists user CSS themes in <userData>/themes. */
  'theme:list': {
    request: z.void(),
    response: z.array(z.object({ id: z.string(), name: z.string() })),
  },
  'theme:read': {
    request: z.object({ id: z.string().min(1).max(255) }),
    response: z.object({ css: z.string() }),
  },
  'theme:openFolder': {
    request: z.void(),
    response: z.void(),
  },

  // ---- Search (packages/search) ----

  /** Every file under a project folder, relative paths with forward slashes. Ignores .git, node_modules and .gitignore'd files. */
  'search:listFiles': {
    request: z.object({ root: absPath }),
    response: z.object({ files: z.array(z.string()), truncated: z.boolean() }),
  },
  /** Starts a find-in-files. Results arrive as search:result events, then search:done. */
  'search:start': {
    request: textSearchQuerySchema,
    response: z.object({ searchId }),
  },
  'search:cancel': {
    request: z.object({ searchId }),
    response: z.void(),
  },
  /** Replaces every match of `query` in the listed files on disk. */
  'search:replace': {
    request: z.object({
      query: textSearchQuerySchema,
      replacement: z.string().max(100000),
      /** Files to change, each with the mtime the search saw. Main skips a file that changed since. */
      files: z.array(z.object({ path: absPath, mtimeMs: z.number() })).max(100000),
    }),
    response: z.object({
      filesChanged: z.number().int(),
      replacements: z.number().int(),
      /** Files that could not be changed, with the reason. */
      failed: z.array(z.object({ path: absPath, message: z.string() })),
      skipped: z.array(skippedFileSchema),
    }),
  },

  // ---- Markdown export (packages/editor-md) ----

  'export:pandocAvailable': {
    request: z.void(),
    response: z.object({ available: z.boolean(), version: z.string().nullable() }),
  },
  /**
   * Exports a document. `html` is a complete, self-contained HTML document
   * (used for html and pdf). `markdown` is used for docx and epub through
   * pandoc. Main asks for the target path.
   */
  'export:run': {
    request: z.object({
      format: exportFormatSchema,
      html: z
        .string()
        .max(256 * 1024 * 1024)
        .optional(),
      markdown: z
        .string()
        .max(256 * 1024 * 1024)
        .optional(),
      documentPath: absPath.nullable(),
      title: z.string().max(512),
    }),
    response: z.object({ path: absPath.nullable() }),
  },

  'updater:check': {
    request: z.void(),
    response: updateStatusSchema,
  },
  /** The last status main sent, for a window that starts listening late. */
  'updater:getStatus': {
    request: z.void(),
    response: updateStatusSchema,
  },
  'updater:install': {
    request: z.void(),
    response: z.void(),
  },
  /** Opens the release page in the default browser (macOS update path before M5). */
  'updater:openDownload': {
    request: z.void(),
    response: z.void(),
  },

  // ---- Workspace additions (M1) ----

  /** Closes the sender's window without asking. The renderer has already dealt with unsaved tabs. */
  'window:close': {
    request: z.void(),
    response: z.void(),
  },
  /** Answers window:flush once the renderer has sent its pending buffers and session. */
  'window:flushed': {
    request: z.void(),
    response: z.void(),
  },
  /** Turns distraction-free mode on or off for the sender's window (full screen plus hidden chrome). */
  'window:setDistractionFree': {
    request: z.object({ enabled: z.boolean() }),
    response: z.void(),
  },
  'window:getDistractionFree': {
    request: z.void(),
    response: z.object({ enabled: z.boolean() }),
  },
  /**
   * True once after the window was closed from the crash dialog in the last
   * run: the renderer then shows its tabs as placeholders that run no kind code.
   */
  'window:getCrashed': {
    request: z.void(),
    response: z.object({ crashed: z.boolean() }),
  },

  // ---- SSH (packages/ssh, M2). Secrets never come back to a renderer. ----

  'ssh:profiles:list': {
    request: z.void(),
    response: z.array(sshProfileSchema),
  },
  /**
   * Creates or updates a profile. For password and passphrase: a string saves
   * it to the SecretStore, null deletes the saved one, absent keeps it.
   */
  'ssh:profiles:save': {
    request: z.object({
      profile: sshProfileSchema,
      password: z.string().max(4096).nullable().optional(),
      passphrase: z.string().max(4096).nullable().optional(),
    }),
    response: sshProfileSchema,
  },
  /** Deletes a profile and its saved secrets. */
  'ssh:profiles:delete': {
    request: z.object({ id: profileIdSchema }),
    response: z.void(),
  },
  /** Imports Host entries from ~/.ssh/config (with Include). Main reads the file itself. */
  'ssh:config:import': {
    request: z.void(),
    response: z.object({
      imported: z.number().int().nonnegative(),
      skipped: z.array(z.object({ host: z.string(), reason: z.string() })),
    }),
  },
  /**
   * Starts a connection and a shell on it. Returns at once; progress comes as
   * ssh:status, questions as ssh:prompt, output as ssh:data.
   */
  'ssh:connect': {
    request: z.object({
      target: sshTargetSchema,
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
      /**
       * False opens the connection without a shell, for SFTP only (the
       * transfer tab). No ssh:data events follow, and ssh:write and
       * ssh:resize are ignored. Forwards from the profile are not started.
       */
      shell: z.boolean().default(true),
      /**
       * False leaves the profile's forwards out. A duplicate tab sets it, since
       * the original tab already holds those local ports.
       */
      forwards: z.boolean().default(true),
    }),
    response: z.object({ connectionId: connectionIdSchema, title: z.string() }),
  },
  'ssh:answer': {
    request: z.object({
      connectionId: connectionIdSchema,
      promptId: z.string().min(1).max(128),
      answer: sshPromptAnswerSchema,
    }),
    response: z.void(),
  },
  /** Attaches a renderer to a live connection. Null if it no longer exists. */
  'ssh:attach': {
    request: z.object({ connectionId: connectionIdSchema }),
    response: z
      .object({
        scrollback: z.string(),
        state: sshConnectionStateSchema,
        /** A prompt still waiting for an answer, so a moved tab can show it. */
        pendingPrompt: z.object({ promptId: z.string(), prompt: sshPromptSchema }).nullable(),
      })
      .nullable(),
  },
  'ssh:write': {
    request: z.object({ connectionId: connectionIdSchema, data: z.string().max(1024 * 1024) }),
    response: z.void(),
  },
  'ssh:resize': {
    request: z.object({
      connectionId: connectionIdSchema,
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
    }),
    response: z.void(),
  },
  'ssh:disconnect': {
    request: z.object({ connectionId: connectionIdSchema }),
    response: z.void(),
  },
  'ssh:forward:start': {
    request: z.object({ connectionId: connectionIdSchema, spec: forwardSpecSchema }),
    response: activeForwardSchema,
  },
  'ssh:forward:stop': {
    request: z.object({ connectionId: connectionIdSchema, forwardId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  'ssh:forward:list': {
    request: z.object({ connectionId: connectionIdSchema }),
    response: z.array(activeForwardSchema),
  },
  /**
   * The address a running forward offers: http://<loopback>:<port>/ for a
   * local forward, the SOCKS address for a dynamic one. Main builds it from
   * its own forward table; the renderer sends only the ids.
   */
  'ssh:forward:link': {
    request: z
      .object({ connectionId: connectionIdSchema, forwardId: z.string().min(1).max(128) })
      .strict(),
    response: forwardLinkSchema,
  },
  /** Removes a host's entries from Boafodesk's own known_hosts file. ~/.ssh/known_hosts is never written. */
  'ssh:knownHosts:forget': {
    request: z.object({
      host: z.string().min(1).max(255),
      port: z.number().int().min(1).max(65535),
    }),
    response: z.object({ removed: z.number().int().nonnegative() }),
  },
  /**
   * Asks the user for a private key file. Returns its path only: the page
   * gets no read access to it, and it is not added to Open recent.
   */
  'ssh:pickKeyFile': {
    request: z.object({}),
    response: z.object({ path: absPath.nullable() }),
  },

  // ---- SFTP on an SSH connection (served by packages/ssh, used by packages/transfer) ----

  /** Resolves a remote path. "." is the login folder. */
  'sftp:realpath': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.object({ path: z.string() }),
  },
  'sftp:list': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.object({ path: z.string(), entries: z.array(remoteEntrySchema) }),
  },
  /**
   * Uploads local files or folders into remoteDir. Every local path must pass
   * PathAccess (chosen in a dialog or dropped). Progress comes as sftp:progress.
   */
  'sftp:upload': {
    request: z.object({
      connectionId: connectionIdSchema,
      localPaths: z.array(absPath).min(1).max(1000),
      remoteDir: z.string().min(1).max(4096),
    }),
    response: z.object({ transferId: z.string() }),
  },
  /** Asks for a local folder, then downloads the remote files or folders into it. Null if cancelled. */
  'sftp:download': {
    request: z.object({
      connectionId: connectionIdSchema,
      remotePaths: z.array(z.string().min(1).max(4096)).min(1).max(1000),
    }),
    response: z.object({ transferId: z.string().nullable() }),
  },
  'sftp:cancel': {
    request: z.object({ transferId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  'sftp:mkdir': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.void(),
  },
  'sftp:rename': {
    request: z.object({
      connectionId: connectionIdSchema,
      from: z.string().min(1).max(4096),
      to: z.string().min(1).max(4096),
    }),
    response: z.void(),
  },
  /** Deletes a file, or a folder with everything in it. */
  'sftp:delete': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.void(),
  },

  // ---- Vault (packages/vault). Main never sends a secret to a renderer. ----

  'vault:status': {
    request: z.void(),
    response: vaultStatusSchema,
  },
  /** Creates the master-password vault and moves saved secrets into it. */
  'vault:create': {
    request: z.object({ password: z.string().min(8).max(1024) }),
    response: vaultStatusSchema,
  },
  'vault:unlock': {
    request: z.object({ password: z.string().min(1).max(1024) }),
    response: z.object({ ok: z.boolean(), status: vaultStatusSchema }),
  },
  'vault:lock': {
    request: z.void(),
    response: vaultStatusSchema,
  },
  'vault:changePassword': {
    request: z.object({
      oldPassword: z.string().min(1).max(1024),
      newPassword: z.string().min(8).max(1024),
    }),
    response: z.object({ ok: z.boolean() }),
  },
  /** Asks for a file and writes every secret to it, encrypted with `passphrase`. Null path if cancelled. */
  'vault:export': {
    request: z.object({ passphrase: z.string().min(8).max(1024) }),
    response: z.object({ path: absPath.nullable() }),
  },
  /** Asks for an export file and merges its secrets in. ok is false for a wrong passphrase. */
  'vault:import': {
    request: z.object({ passphrase: z.string().min(1).max(1024) }),
    response: z.object({ ok: z.boolean(), imported: z.number().int().nonnegative() }),
  },

  // ---- File transfer (packages/transfer, M3) ----

  'transfer:sites:list': {
    request: z.void(),
    response: z.array(transferSiteSchema),
  },
  /** Creates or updates an FTP site. password: a string saves it, null deletes it, absent keeps it. */
  'transfer:sites:save': {
    request: z.object({
      site: transferSiteSchema,
      password: z.string().max(4096).nullable().optional(),
    }),
    response: transferSiteSchema,
  },
  /** Deletes a site and its saved password. */
  'transfer:sites:delete': {
    request: z.object({ id: profileIdSchema }),
    response: z.void(),
  },
  /**
   * Starts an FTP or FTPS connection. Returns at once; progress comes as
   * ftp:status, questions as ftp:prompt. The connection belongs to the sender's
   * window until another window attaches to it.
   */
  'ftp:connect': {
    request: z.object({ target: ftpTargetSchema }),
    response: z.object({ connectionId: connectionIdSchema, title: z.string() }),
  },
  'ftp:answer': {
    request: z.object({
      connectionId: connectionIdSchema,
      promptId: z.string().min(1).max(128),
      answer: ftpPromptAnswerSchema,
    }),
    response: z.void(),
  },
  /** Attaches a renderer to a live FTP connection, e.g. after its tab moved. Null if it no longer exists. */
  'ftp:attach': {
    request: z.object({ connectionId: connectionIdSchema }),
    response: z
      .object({
        state: sshConnectionStateSchema,
        title: z.string(),
        pendingPrompt: z.object({ promptId: z.string(), prompt: ftpPromptSchema }).nullable(),
      })
      .nullable(),
  },
  'ftp:disconnect': {
    request: z.object({ connectionId: connectionIdSchema }),
    response: z.void(),
  },
  /** Forgets every accepted certificate for host:port. */
  'ftp:certificates:forget': {
    request: z.object({
      host: z.string().min(1).max(255),
      port: z.number().int().min(1).max(65535),
    }),
    response: z.object({ removed: z.number().int().nonnegative() }),
  },

  // Remote file operations on any connection: an SSH connection (over SFTP) or an FTP connection.

  'transfer:fs:realpath': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.object({ path: z.string() }),
  },
  'transfer:fs:list': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.object({ path: z.string(), entries: z.array(remoteEntrySchema) }),
  },
  'transfer:fs:mkdir': {
    request: z.object({ connectionId: connectionIdSchema, path: z.string().min(1).max(4096) }),
    response: z.void(),
  },
  'transfer:fs:rename': {
    request: z.object({
      connectionId: connectionIdSchema,
      from: z.string().min(1).max(4096),
      to: z.string().min(1).max(4096),
    }),
    response: z.void(),
  },
  /** Deletes files, or folders with everything in them. */
  'transfer:fs:delete': {
    request: z.object({
      connectionId: connectionIdSchema,
      paths: z.array(z.string().min(1).max(4096)).min(1).max(1000),
    }),
    response: z.void(),
  },

  // The local pane. Every path must pass PathAccess.

  /** One level of a local folder with sizes and times, folders first, then by name. */
  'transfer:local:list': {
    request: z.object({ path: absPath }),
    response: z.object({ path: absPath, entries: z.array(remoteEntrySchema) }),
  },
  /** Asks for a local folder and grants it. Null if cancelled. */
  'transfer:local:pickFolder': {
    request: z.object({ defaultPath: absPath.optional() }),
    response: z.object({ path: absPath.nullable() }),
  },

  // The transfer queue, shared by every window.

  /**
   * Queues files and folders. Upload: sources are local paths (each must pass
   * PathAccess), targetDir is remote. Download: sources are remote paths,
   * targetDir is a local folder that must pass PathAccess. Folders are
   * expanded into one job per file in the background.
   */
  'transfer:queue:add': {
    request: z.object({
      connectionId: connectionIdSchema,
      direction: transferDirectionSchema,
      sources: z.array(z.string().min(1).max(4096)).min(1).max(1000),
      targetDir: z.string().min(1).max(4096),
    }),
    response: z.object({ batchId: z.string() }),
  },
  'transfer:queue:list': {
    request: z.void(),
    response: z.array(transferJobSchema),
  },
  /** Applies an action to the listed jobs, or to every job it applies to when jobIds is absent. */
  'transfer:queue:control': {
    request: z.object({
      action: queueActionSchema,
      jobIds: z.array(z.string().min(1).max(128)).max(100000).optional(),
    }),
    response: z.void(),
  },
  /**
   * Moves the unfinished jobs of an SFTP connection that ended to a new
   * connection to the same server, where they resume. Main allows it only
   * when `to` is live and has the same host, port, user name and host key as
   * `from`. rebound is false when main refused.
   */
  'transfer:queue:rebind': {
    request: z.object({ from: connectionIdSchema, to: connectionIdSchema }),
    response: z.object({ rebound: z.boolean() }),
  },

  // Remote file editing.

  /**
   * Downloads a remote file into a private cache folder, grants it and returns
   * its local path for WorkbenchServices.openFile. Main uploads the file again
   * after every save and sends transfer:edit:status. If the remote file changed
   * since it was downloaded, main does not upload and reports "conflict".
   */
  'transfer:edit:open': {
    request: z.object({
      connectionId: connectionIdSchema,
      remotePath: z.string().min(1).max(4096),
    }),
    response: z.object({ editId: z.string(), localPath: absPath }),
  },
  /** Answers a conflict: overwrite uploads the local copy anyway, skip keeps the remote file. */
  'transfer:edit:resolve': {
    request: z.object({
      editId: z.string().min(1).max(128),
      action: z.enum(['overwrite', 'skip']),
    }),
    response: z.void(),
  },

  // ---- Importers (packages/vault, M3) ----

  /** Session files of other apps found in their default places on this machine. */
  'import:detect': {
    request: z.void(),
    response: z.array(
      z.object({ source: importSourceSchema, location: z.string(), entries: z.number().int() }),
    ),
  },
  /**
   * Imports from a source. file "default" reads the default place found by
   * import:detect; "pick" asks for a file. Null if the user cancelled the dialog.
   */
  'import:run': {
    request: z.object({ source: importSourceSchema, file: z.enum(['default', 'pick']) }),
    response: importResultSchema.nullable(),
  },

  // ---- Speed dashboard (packages/speed, M4) ----

  'speed:providers': {
    request: z.void(),
    response: z.array(speedProviderInfoSchema),
  },
  /** Records that the user accepted the provider's privacy notice. */
  'speed:consent': {
    request: z.object({ provider: speedProviderIdSchema }),
    response: z.void(),
  },
  /**
   * Starts a manual test. Rejects when the provider has no consent or cannot
   * run, or when a test is already running. Progress comes as speed:test.
   */
  'speed:test:start': {
    request: z.object({ provider: speedProviderIdSchema }),
    response: z.object({ testId: z.string() }),
  },
  'speed:test:cancel': {
    request: z.object({ testId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  /** The running test, or null. For tabs that open while a test runs. */
  'speed:test:current': {
    request: z.void(),
    response: speedTestStatusSchema.nullable(),
  },
  /**
   * Starts sending speed:live to the sender's window and returns the samples
   * of the last 5 minutes. Main samples OS counters only while some window
   * holds a subscription.
   */
  'speed:live:subscribe': {
    request: z.void(),
    response: z.object({ subscriptionId: z.string(), samples: z.array(liveSampleSchema) }),
  },
  'speed:live:unsubscribe': {
    request: z.object({ subscriptionId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  'speed:history': {
    request: historyQuerySchema,
    response: speedHistorySchema,
  },
  /** Asks where to save, then writes the results as CSV. path is null if cancelled. */
  'speed:export': {
    request: historyQuerySchema,
    response: z.object({ path: absPath.nullable() }),
  },
  /** Every network with results or seen by the app, and the one in use now (null if unknown). */
  'speed:networks:list': {
    request: z.void(),
    response: z.object({
      networks: z.array(speedNetworkSchema),
      currentId: networkIdSchema.nullable(),
    }),
  },
  /** name: a string renames, null goes back to the detected label, absent keeps it. */
  'speed:networks:update': {
    request: z.object({
      id: networkIdSchema,
      name: z.string().min(1).max(128).nullable().optional(),
      metered: meteredModeSchema.optional(),
    }),
    response: speedNetworkSchema,
  },
  /** Moves every result of `from` to `into` and deletes `from`, e.g. after a router swap. */
  'speed:networks:merge': {
    request: z.object({ from: networkIdSchema, into: networkIdSchema }),
    response: z.void(),
  },
  'speed:scheduler:status': {
    request: z.void(),
    response: schedulerStatusSchema,
  },
  /**
   * True for the first call after the app started, when speed.dashboardOnStartup
   * is on. That window opens the dashboard as its first tab.
   */
  'speed:startup': {
    request: z.void(),
    response: z.object({ openDashboard: z.boolean() }),
  },

  // ---- IP scanner (packages/netscan, M5) ----

  /** IPv4 subnets of this machine's interfaces, primary first. */
  'scanner:subnets': {
    request: z.void(),
    response: z.array(localSubnetSchema),
  },
  /** Parses a target as the user types, without scanning. */
  'scanner:targets:check': {
    request: z.object({ target: scanTargetTextSchema }),
    response: targetCheckSchema,
  },
  /**
   * Starts a scan. Main shows a native confirmation on the sender's window
   * first when the target is public or the port profile is "full", and
   * resolves null if the user declined. Rejects when the target does not
   * parse or is too large, or another scan runs (one at a time). Progress
   * comes as scanner:progress, hosts in batches as scanner:hosts.
   */
  'scanner:start': {
    request: scanRequestSchema,
    response: z.object({ scanId: scanIdSchema }).nullable(),
  },
  'scanner:cancel': {
    request: z.object({ scanId: scanIdSchema }),
    response: z.void(),
  },
  /**
   * The running or last finished scan with its hosts, or null. Main keeps
   * only the latest scan until the app quits, so a tab that opens or moves
   * windows can catch up.
   */
  'scanner:current': {
    request: z.void(),
    response: z
      .object({ status: scanStatusSchema, hosts: z.array(scanHostSchema).max(65_536) })
      .nullable(),
  },
  'scanner:saved:list': {
    request: z.void(),
    response: z.array(savedScanSummarySchema).max(10_000),
  },
  'scanner:saved:get': {
    request: z.object({ id: savedScanIdSchema }),
    response: savedScanSchema,
  },
  /** Saves the alive hosts of a finished scan held in main. */
  'scanner:saved:save': {
    request: z.object({ scanId: scanIdSchema, name: z.string().min(1).max(128) }),
    response: savedScanSummarySchema,
  },
  'scanner:saved:rename': {
    request: z.object({ id: savedScanIdSchema, name: z.string().min(1).max(128) }),
    response: savedScanSummarySchema,
  },
  'scanner:saved:delete': {
    request: z.object({ id: savedScanIdSchema }),
    response: z.void(),
  },
  /** Compares an older scan with a newer one. */
  'scanner:diff': {
    request: z.object({ before: scanSourceSchema, after: scanSourceSchema }),
    response: scanDiffSchema,
  },
  /** Asks where to save, then writes the scan's alive hosts as CSV. path is null if cancelled. */
  'scanner:export': {
    request: scanSourceSchema,
    response: z.object({ path: absPath.nullable() }),
  },
  /** Sends a Wake-on-LAN magic packet. Rejects a broadcast address off the local subnets. */
  'scanner:wake': {
    request: wakeRequestSchema,
    response: z.void(),
  },
  'scanner:oui:status': {
    request: z.void(),
    response: ouiStatusSchema,
  },
  /**
   * Records the user's consent and downloads the IEEE vendor list. Resolves
   * when the download ended; the status says whether it worked.
   */
  'scanner:oui:download': {
    request: z.void(),
    response: ouiStatusSchema,
  },

  // ---- Network tools (packages/netscan, M5.11) ----

  /** Which OS commands the tools found. Traceroute may be missing, or hidden in the Flatpak build. */
  'nettools:capabilities': {
    request: z.void(),
    response: netToolsCapabilitiesSchema,
  },
  /**
   * Starts a tool run. The renderer makes the run id. Results come as
   * nettools:event to the sender's window only, ending with "finished".
   * Rejects a run id in use, a port list over the limit, a second traceroute
   * and more than NET_TOOLS_MAX_RUNS runs at once. No confirmation: checking
   * a public host is what these tools are for.
   */
  'nettools:start': {
    request: z.object({ runId: netToolRunIdSchema, job: netToolJobSchema }),
    response: z.void(),
  },
  /** Stops a run this window started. Ignored for any other run. */
  'nettools:cancel': {
    request: z.object({ runId: netToolRunIdSchema }),
    response: z.void(),
  },

  // ---- API client (packages/apiclient, M5.7) ----

  /**
   * Resolves variables and secrets in main, then sends the request through
   * api-host and resolves when it finished, failed or was cancelled. The
   * renderer picks requestId so it can cancel before this resolves. The first
   * send of a secret to an origin it was not sent to before asks in a native
   * dialog. allowRedirectTo lists origins the user agreed to follow a 307 or
   * 308 to after a redirect-needs-confirmation result. Progress comes as
   * api:request:progress. tabId names the sending tab, so api:tab:closed
   * can cancel its requests and delete its spool files.
   */
  'api:request:send': {
    request: z.object({
      requestId: apiRequestIdSchema,
      tabId: z.string().min(1).max(128),
      template: apiRequestTemplateSchema,
      scope: apiScopeSchema,
      allowRedirectTo: z.array(apiOriginSchema).max(API_REDIRECT_MAX).default([]),
    }),
    response: apiSendResultSchema,
  },
  /** Stops a running request. Its send resolves with the error code cancelled. */
  'api:request:cancel': {
    request: z.object({ requestId: apiRequestIdSchema }),
    response: z.void(),
  },
  /**
   * The request as a curl command line, built in main with every secret
   * written as <secret:name>. Fails with the same errors as a send would
   * before it reaches the network.
   */
  'api:curl': {
    request: z.object({ template: apiRequestTemplateSchema, scope: apiScopeSchema }),
    response: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), text: z.string().max(4 * 1024 * 1024) }),
      z.object({ ok: z.literal(false), error: apiErrorSchema }),
    ]),
  },
  /**
   * Stores a secret in the vault. The tab sends the value once and keeps
   * only the name. A new value starts with no allowed origins. Rejects when
   * the vault is locked.
   */
  'api:secret:set': {
    request: z.object({
      scope: apiScopeSchema,
      name: apiSecretNameSchema,
      value: z.string().min(1).max(16_384),
    }),
    response: z.void(),
  },
  'api:secret:delete': {
    request: z.object({ scope: apiScopeSchema, name: apiSecretNameSchema }),
    response: z.void(),
  },
  /** Names of the secrets stored for a scope, with their allowed origins. Never values. */
  'api:secret:list': {
    request: z.object({ scope: apiScopeSchema }),
    response: z.object({ secrets: z.array(apiSecretInfoSchema).max(1000) }),
  },
  /** The collections the user created or opened, newest first. */
  'api:collections:list': {
    request: z.void(),
    response: z.array(apiCollectionSummarySchema).max(1000),
  },
  /** Asks for an empty folder in a native dialog, then writes a manifest there. Null if cancelled. */
  'api:collections:create': {
    request: z.object({ name: z.string().min(1).max(256) }),
    response: apiCollectionSchema.nullable(),
  },
  /** Asks for a collection folder in a native dialog. Null if cancelled. Rejects a folder without a manifest. */
  'api:collections:open': {
    request: z.void(),
    response: apiCollectionSchema.nullable(),
  },
  /** Reads the collection's folder again: manifest and request files. */
  'api:collections:get': {
    request: z.object({ collectionId: apiCollectionIdSchema }),
    response: apiCollectionSchema,
  },
  'api:collections:rename': {
    request: z.object({ collectionId: apiCollectionIdSchema, name: z.string().min(1).max(256) }),
    response: apiCollectionSummarySchema,
  },
  /** Removes the collection from the list. Its folder and vault secrets stay. */
  'api:collections:forget': {
    request: z.object({ collectionId: apiCollectionIdSchema }),
    response: z.void(),
  },
  'api:requests:get': {
    request: z.object({ collectionId: apiCollectionIdSchema, slug: apiRequestSlugSchema }),
    response: apiRequestTemplateSchema,
  },
  /**
   * Writes a request file. slug null makes a new file named from the
   * template's name. When the token scan finds token-like values and
   * allowTokens is not true, nothing is written and findings lists them.
   */
  'api:requests:save': {
    request: z.object({
      collectionId: apiCollectionIdSchema,
      slug: apiRequestSlugSchema.nullable(),
      template: apiRequestTemplateSchema,
      allowTokens: z.boolean().default(false),
    }),
    response: z.object({
      saved: z.boolean(),
      slug: apiRequestSlugSchema.nullable(),
      findings: z.array(apiTokenFindingSchema).max(1000),
    }),
  },
  /** Renames the request and its file. Returns the new slug. */
  'api:requests:rename': {
    request: z.object({
      collectionId: apiCollectionIdSchema,
      slug: apiRequestSlugSchema,
      name: z.string().min(1).max(256),
    }),
    response: z.object({ slug: apiRequestSlugSchema }),
  },
  'api:requests:delete': {
    request: z.object({ collectionId: apiCollectionIdSchema, slug: apiRequestSlugSchema }),
    response: z.void(),
  },
  'api:environments:get': {
    request: z.object({ collectionId: apiCollectionIdSchema }),
    response: apiEnvironmentsFileSchema,
  },
  /**
   * Writes environments.json. Like api:requests:save, token-like plain
   * values stop the write unless allowTokens is true. Deleting an
   * environment deletes its vault secrets.
   */
  'api:environments:save': {
    request: z.object({
      collectionId: apiCollectionIdSchema,
      environments: apiEnvironmentsFileSchema,
      allowTokens: z.boolean().default(false),
    }),
    response: z.object({
      saved: z.boolean(),
      findings: z.array(apiTokenFindingSchema).max(1000),
    }),
  },
  /**
   * Loads a spec from a file. path null asks in a native dialog (null if
   * cancelled); a path must be one the renderer may read. Remote $refs are
   * fetched only from allowedOrigins, kept by the tab for the session.
   */
  'api:spec:openFile': {
    request: z.object({
      path: absPath.nullable(),
      allowedOrigins: z.array(apiOriginSchema).max(API_SPEC_REF_DOCS_MAX).default([]),
    }),
    response: z.object({ path: absPath, result: apiSpecResultSchema }).nullable(),
  },
  /** Fetches a spec from an http or https URL through api-host, then loads it like a file. */
  'api:spec:openUrl': {
    request: z.object({
      url: z.string().min(1).max(8192),
      allowedOrigins: z.array(apiOriginSchema).max(API_SPEC_REF_DOCS_MAX).default([]),
    }),
    response: apiSpecResultSchema,
  },
  /**
   * Shows the last failing certificate for the host in a native dialog with
   * a warning that trust covers every port of the host. trusted is false if
   * the user declined or main has no failing certificate for it.
   */
  'api:cert:trust': {
    request: z.object({ hostname: z.string().min(1).max(255) }),
    response: z.object({ trusted: z.boolean() }),
  },
  /** Host names with a trusted certificate, with its SHA-256 fingerprint. */
  'api:cert:trusted': {
    request: z.void(),
    response: z
      .array(z.object({ hostname: z.string().max(255), fingerprint256: z.string().max(256) }))
      .max(10_000),
  },
  'api:cert:untrust': {
    request: z.object({ hostname: z.string().min(1).max(255) }),
    response: z.void(),
  },
  /** Asks where to save in a native dialog, then copies the spool file there. path is null if cancelled. */
  'api:spool:saveAs': {
    request: z.object({ spoolId: apiSpoolIdSchema }),
    response: z.object({ path: absPath.nullable() }),
  },
  /** Deletes a spool file the tab no longer shows. Main also deletes them when the tab closes and on quit. */
  'api:spool:release': {
    request: z.object({ spoolId: apiSpoolIdSchema }),
    response: z.void(),
  },
  /** Requests sent since the app started, newest first. In memory only. */
  'api:history:list': {
    request: z.void(),
    response: z.array(apiHistoryEntrySchema).max(API_HISTORY_MAX),
  },
  /**
   * The tab closed: main cancels its requests, deletes its spool files and,
   * for a scratch tab, its secrets. Not called when a tab moves windows.
   */
  'api:tab:closed': {
    request: z.object({ tabId: z.string().min(1).max(128) }),
    response: z.void(),
  },

  // ---- M4.6 ----

  /**
   * Moves every tab of every other window into the sender's window, then
   * closes the emptied windows. Main sends window:mergeInto to each of them
   * and resolves once each has closed or a time limit passed. windows is
   * the number of windows that merged; failed counts those still open.
   */
  'window:mergeAll': {
    request: z.void(),
    response: z.object({
      windows: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
  },
  /**
   * Reopens the sender's window with its tabs, for a theme that needs a
   * window option set at creation. Used only if runtime materials fail.
   */
  'window:reopen': {
    request: z.void(),
    response: z.void(),
  },
  /**
   * Shows a native menu at a point in the sender's window. Resolves with the
   * id of the chosen item, or null when the menu closed without a choice.
   * With edit, main adds cut, copy, paste and select all for the focused field.
   */
  'menu:popup': {
    request: z.object({
      items: z.array(contextMenuItemSpecSchema).max(64),
      /** CSS pixels in the window, as MouseEvent.clientX and clientY. Main rounds them. */
      x: z.number().min(0).max(100_000),
      y: z.number().min(0).max(100_000),
      edit: z.boolean().optional(),
    }),
    response: z.object({ id: z.string().nullable() }),
  },
  /**
   * Shows the application menu (File, Edit, Window, Help) at a point in the
   * sender's window. Windows draws no menu bar under the app's own title
   * bar, so its title bar button and F10 open the menu this way. Does
   * nothing on macOS, where the menu is in the system menu bar.
   */
  'menu:showApp': {
    request: z.object({
      /** CSS pixels in the window, as for menu:popup. Main rounds them. */
      x: z.number().min(0).max(100_000),
      y: z.number().min(0).max(100_000),
    }),
    response: z.void(),
  },
  /** The theme and native material main has set for the sender's window. */
  'appearance:get': {
    request: z.void(),
    response: appearanceStateSchema,
  },
  /**
   * Whether a program other than the shell runs in the foreground of a local
   * terminal, and its name if known. busy is false when it cannot be told.
   */
  'pty:foreground': {
    request: z.object({ sessionId }),
    response: z.object({ busy: z.boolean(), name: z.string().max(256).nullable() }),
  },
  /**
   * The folder a local terminal is in now, for Duplicate: the last OSC 7
   * report, else the shell process's folder (macOS and Linux), else the folder
   * the shell started in. Null when none is known.
   */
  'pty:cwd': {
    request: z.object({ sessionId }),
    response: z.object({ cwd: z.string().max(4096).nullable() }),
  },

  // ---- VNC viewer (packages/vnc, M5.6) ----

  'vnc:profiles:list': {
    request: z.void(),
    response: z.array(vncProfileSchema),
  },
  /**
   * Saves a profile. password: a string saves it, null deletes the saved one,
   * absent keeps it. Changing the host, port or route deletes a saved
   * password unless a new one comes with the request.
   */
  'vnc:profiles:save': {
    request: z.object({
      profile: vncProfileSchema,
      password: z.string().max(4096).nullable().optional(),
    }),
    response: vncProfileSchema,
  },
  /** Deletes the profile and its saved password. */
  'vnc:profiles:delete': {
    request: z.object({ profileId: profileIdSchema }),
    response: z.void(),
  },
  /**
   * Starts a session and returns at once. Progress comes as vnc:status,
   * questions as vnc:prompt, and once signed in the window gets the
   * session's MessagePort on the vnc:port port channel. A route through SSH
   * needs `tunnel`: a ready SSH connection this window owns. The session
   * starts view-only with the clipboard off.
   */
  'vnc:connect': {
    request: z.object({ target: vncTargetSchema, tunnel: vncTunnelSchema.optional() }),
    response: z.object({ sessionId: vncSessionIdSchema, title: z.string().max(512) }),
  },
  'vnc:answer': {
    request: z.object({
      sessionId: vncSessionIdSchema,
      promptId: z.string().min(1).max(128),
      answer: vncPromptAnswerSchema,
    }),
    response: z.void(),
  },
  /**
   * Moves a live session (and the SSH connection it runs through) to this
   * window, for a tab that moved. The window then gets a new port on
   * vnc:port. Null if the session no longer exists.
   */
  'vnc:attach': {
    request: z.object({ sessionId: vncSessionIdSchema }),
    response: z
      .object({
        state: vncSessionStateSchema,
        options: vncSessionOptionsSchema,
        pendingPrompt: z.object({ promptId: z.string(), prompt: vncPromptSchema }).nullable(),
      })
      .nullable(),
  },
  'vnc:options': {
    request: z.object({ sessionId: vncSessionIdSchema, options: vncSessionOptionsSchema }),
    response: z.void(),
  },
  /** Ends the session and the SSH connection it ran through. */
  'vnc:disconnect': {
    request: z.object({ sessionId: vncSessionIdSchema }),
    response: z.void(),
  },
  /**
   * The text on this computer's clipboard, for a session of this window whose
   * clipboardToServer option is on and which is not view-only. Null otherwise
   * or when the clipboard holds no text. The app's pages may not read the
   * clipboard themselves, so main reads it.
   */
  'vnc:clipboard:read': {
    request: z.object({ sessionId: vncSessionIdSchema }),
    response: z.object({ text: z.string().max(VNC_CLIPBOARD_MAX).nullable() }),
  },
  /** Puts text the server sent on this computer's clipboard, for a session of this window. */
  'vnc:clipboard:write': {
    request: z.object({ sessionId: vncSessionIdSchema, text: z.string().max(VNC_CLIPBOARD_MAX) }),
    response: z.void(),
  },

  // ---- M5.9 file viewers ----

  /**
   * Reads a slice of a PDF file inside a granted path. Refuses other file
   * types and files over PDF_VIEW_MAX_BYTES. Throws for a path not granted.
   * Main checks the grant on the path as given and on its canonical path, so
   * a `.pdf` link inside a granted folder cannot reach a file outside it.
   */
  'viewer:pdf:read': {
    request: pdfReadRequestSchema,
    response: pdfReadResultSchema,
  },
  /** A pdf.js data file shipped with the app (see pdfAssetRequestSchema). Null if there is none. */
  'viewer:pdf:asset': {
    request: pdfAssetRequestSchema,
    response: pdfAssetResultSchema,
  },
  /**
   * Issues a `kd-preview:` token for an HTML file inside a granted path, for
   * one tab of the sender's window. Throws for a path not granted, checked on
   * the given and the canonical path. Main keys tokens by (sender window,
   * tabId), never by tabId alone, since tab ids come from the renderer and
   * survive a move between windows. It throws past
   * PREVIEW_TOKENS_PER_WINDOW_MAX live tokens in one window, and forgets a
   * window's tokens when the window closes. `allowRemote` is the renderer's
   * word; it adds no new path, since the window already loads https images.
   */
  'viewer:preview:open': {
    request: previewOpenRequestSchema,
    response: previewOpenResultSchema,
  },
  /** Forgets the tab's token in the sender's window. Sent when the tab closes or moves to another window. */
  'viewer:preview:close': {
    request: z.object({ tabId: z.string().min(1).max(128) }),
    response: z.void(),
  },

  // ---- M5.16 tree and binary views ----

  /**
   * Reads at most BYTES_READ_MAX bytes from an offset of any granted regular
   * file, for the binary view and the tree's parser worker. Throws for a path
   * not granted, checked on the path as given and on its canonical path, as
   * viewer:pdf:read does. Main opens the file read-only for each call and
   * closes it before answering, so no handle outlives a request. No channel
   * writes bytes to a file (record 0033, row 13).
   */
  'viewer:bytes:read': {
    request: bytesReadRequestSchema,
    response: bytesReadResultSchema,
  },
  /**
   * Starts a search of a granted regular file from `from` to its end, in
   * 1 MB chunks that overlap by the pattern's length less one byte. Main
   * reads the bytes read-only and does not parse them. Results come as
   * viewer:bytes:search:event to the sender's window only. A tab has one
   * search at a time: a new start for the same (window, tabId) cancels the
   * earlier one. Main cancels a window's searches when its page closes,
   * reloads, navigates or crashes. Same grant and file type checks as
   * viewer:bytes:read. Resolves once the search is running, or with the
   * reason it could not start.
   */
  'viewer:bytes:search:start': {
    request: binarySearchStartSchema,
    response: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true) }),
      z.object({
        ok: z.literal(false),
        reason: z.enum(['missing', 'not-file', 'pattern-too-long']),
      }),
    ]),
  },
  /** Stops a search this window started. Ignored for any other id. Ends with a "cancelled" event. */
  'viewer:bytes:search:cancel': {
    request: z.object({ searchId: binarySearchIdSchema }),
    response: z.void(),
  },

  // ---- Clipboard (write-only; record 0038) ----

  /** Writes plain text to the system clipboard. Reading remains off-limits to renderers. */
  'clipboard:writeText': {
    request: z.object({ text: z.string().max(CLIPBOARD_WRITE_MAX) }),
    response: z.void(),
  },
} as const;

/** One-way events sent from main to a renderer. */
export const eventChannels = {
  'tab:adopt': z.object({ tab: serializedTabSchema }),
  'pty:data': z.object({ sessionId, data: z.string() }),
  'pty:exit': z.object({
    sessionId,
    exitCode: z.number().int(),
    signal: z.number().int().optional(),
  }),
  'updater:status': updateStatusSchema,
  'settings:changed': z.object({ key: z.string(), value: z.unknown() }),
  'file:changed': z.object({
    path: absPath,
    change: z.enum(['changed', 'deleted']),
    mtimeMs: z.number().nullable(),
    /** True when the app itself wrote this version, such as Replace all in project search. */
    ownWrite: z.boolean().optional(),
  }),
  'project:changed': z.object({ folders: z.array(absPath) }),
  'search:result': z.object({
    searchId,
    path: absPath,
    /** Modified time of the file when it was searched. */
    mtimeMs: z.number(),
    matches: z.array(textMatchSchema),
  }),
  'search:done': z.object({
    searchId,
    filesSearched: z.number().int().nonnegative(),
    /** True if the search stopped at the result limit. */
    truncated: z.boolean(),
    error: z.string().optional(),
    /** Files left out, e.g. when the pattern took too long. At most 100 are listed. */
    skipped: z.array(skippedFileSchema).max(100),
    skippedCount: z.number().int().nonnegative(),
  }),

  // ---- Workspace additions (M1) ----

  /** Main is about to quit: send pending buffers and the session, then call window:flushed. */
  'window:flush': z.object({}),
  /** The user closes a window that has unsaved tabs while other windows stay open. The renderer asks what to do. */
  'window:confirmClose': z.object({}),
  /** Distraction-free mode changed outside the renderer, e.g. the user left full screen. */
  'window:distractionFree': z.object({ enabled: z.boolean() }),

  // ---- M2 ----

  'ssh:data': z.object({ connectionId: connectionIdSchema, data: z.string() }),
  'ssh:status': z.object({
    connectionId: connectionIdSchema,
    state: sshConnectionStateSchema,
    /** The hop being set up, "user@host:port". */
    hop: z.string().optional(),
    message: z.string().optional(),
    hostKeyMismatch: hostKeyMismatchSchema.optional(),
  }),
  'ssh:prompt': z.object({
    connectionId: connectionIdSchema,
    promptId: z.string().min(1).max(128),
    prompt: sshPromptSchema,
  }),
  'ssh:forwards': z.object({
    connectionId: connectionIdSchema,
    forwards: z.array(activeForwardSchema),
  }),
  'ssh:profilesChanged': z.object({}),
  'sftp:progress': transferProgressSchema,
  'vault:changed': vaultStatusSchema,

  // ---- M3 ----

  'ftp:status': z.object({
    connectionId: connectionIdSchema,
    state: sshConnectionStateSchema,
    message: z.string().optional(),
  }),
  'ftp:prompt': z.object({
    connectionId: connectionIdSchema,
    promptId: z.string().min(1).max(128),
    prompt: ftpPromptSchema,
  }),
  'transfer:sitesChanged': z.object({}),
  /** Jobs that changed since the last event, and jobs removed from the list. Sent to every window. */
  'transfer:queue': z.object({
    jobs: z.array(transferJobSchema),
    removed: z.array(z.string()),
  }),
  'transfer:edit:status': z.object({
    editId: z.string(),
    remotePath: z.string(),
    state: remoteEditStateSchema,
    message: z.string().optional(),
  }),

  // ---- M4 ----

  /** Progress of the running test. Sent to every window. */
  'speed:test': speedTestStatusSchema,
  /** A test finished and its result is in history. Sent to every window. */
  'speed:result': z.object({ result: speedResultSchema }),
  /** New live samples, about once a second. Sent to subscribed windows only. */
  'speed:live': z.object({ samples: z.array(liveSampleSchema) }),
  'speed:scheduler': schedulerStatusSchema,
  /** Networks were added, renamed, re-marked or merged, or the current network changed. */
  'speed:networksChanged': z.object({}),

  // ---- M5.7 ----

  /** Bytes received so far by a running request, at most every 250 ms. Sent to the window that sent it. */
  'api:request:progress': z.object({
    requestId: apiRequestIdSchema,
    receivedBytes: z.number().int().nonnegative(),
    contentLength: z.number().int().nonnegative().nullable(),
  }),
  /** A request was added to the history. Sent to every window. */
  'api:history:changed': z.object({}),
  /** A collection was created, opened, renamed or forgotten, or its files changed. Sent to every window. */
  'api:collections:changed': z.object({ collectionId: apiCollectionIdSchema.nullable() }),

  // ---- M4.6 ----

  /** Merge all windows: send every tab to this window with tab:transfer, then close. */
  'window:mergeInto': z.object({ targetWindowId: windowId }),
  /** How a merge started from the app menu went, sent to the window the tabs went to. */
  'window:mergeDone': z.object({
    windows: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  /** The theme, the OS contrast or transparency settings, or the window material changed. */
  'appearance:changed': appearanceStateSchema,
  /** An application menu item asks the window to run one of its commands. */
  'app:command': z.object({ commandId: z.enum(MENU_COMMAND_IDS) }),
  /**
   * Files to open as tabs, already granted: from the OS (command line, a
   * second launch, macOS open-file) or the Open recent menu.
   */
  'app:openFiles': z.object({ paths: z.array(absPath).min(1).max(100) }),
  // ---- M5 ----

  /** Progress of the running scan. Sent to every window. */
  'scanner:progress': scanStatusSchema,
  /**
   * Hosts found or updated since the last event, at most every 250 ms.
   * Sent to every window, so a scanner tab that moves keeps its results.
   */
  'scanner:hosts': z.object({ scanId: scanIdSchema, hosts: z.array(scanHostSchema).max(65_536) }),
  /** Saved scans were added, renamed or deleted. */
  'scanner:savedChanged': z.object({}),
  'scanner:oui': ouiStatusSchema,

  // ---- M5.11 ----

  /** One event of a network tool run, sent only to the window that started it. */
  'nettools:event': z.object({ runId: netToolRunIdSchema, event: netToolEventSchema }),

  // ---- M5.6 ----

  'vnc:status': z.object({
    sessionId: vncSessionIdSchema,
    state: vncSessionStateSchema,
    /** Set with closed and error. */
    reason: vncCloseReasonSchema.optional(),
    /** Short text for the user, never a password or a path. */
    message: z.string().max(1000).optional(),
    /** The desktop name the server sent, once ready. Capped and stripped of control characters. */
    desktopName: z.string().max(256).optional(),
  }),
  'vnc:prompt': z.object({
    sessionId: vncSessionIdSchema,
    promptId: z.string().min(1).max(128),
    prompt: vncPromptSchema,
  }),
  'vnc:profilesChanged': z.object({}),
  /**
   * M5.9: a preview frame tried to go to a web or mail link. Sent only to the
   * window that owns the token. Main drops URLs over 8192 characters and
   * sends at most a few per second per tab, since a page can trigger this
   * with a meta refresh. See previewBlockedNavigationSchema.
   */
  'viewer:preview:blocked': previewBlockedNavigationSchema,
  /** M5.16: progress and the end of a binary search, to the window that started it. */
  'viewer:bytes:search:event': binarySearchEventSchema,
} as const;

/**
 * Events that carry one MessagePort from main to a renderer. Main sends them
 * with MainRegistry.sendPort. The preload passes the port to the page with
 * window.postMessage (a MessagePort cannot cross the context bridge), and the
 * page receives it with listenForPorts() from this package.
 */
export const portChannels = {
  /**
   * The byte channel of a signed-in session: RFB messages from the server's
   * ServerInit on, as ArrayBuffers. See packages/vnc for the protocol on it.
   */
  'vnc:port': z.object({ sessionId: vncSessionIdSchema }),
} as const;

export type PortChannel = keyof typeof portChannels;
export type PortPayload<C extends PortChannel> = z.output<(typeof portChannels)[C]>;

export function isPortChannel(value: unknown): value is PortChannel {
  return typeof value === 'string' && Object.hasOwn(portChannels, value);
}

/** The type of the window message the preload posts with a port. */
export const PORT_MESSAGE_TYPE = 'boafodesk:port';

/** The data of that window message. */
export interface PortMessage {
  readonly type: typeof PORT_MESSAGE_TYPE;
  readonly channel: PortChannel;
  readonly payload: unknown;
}

/**
 * Calls `listener` with each port main sends on `channel` to this window.
 * Only messages the preload posted to this same window count. Returns a
 * function that stops listening.
 */
export function listenForPorts<C extends PortChannel>(
  target: Window,
  channel: C,
  listener: (payload: PortPayload<C>, port: MessagePort) => void,
): () => void {
  const onMessage = (event: MessageEvent): void => {
    // Only scripts of this same window, the preload among them, post with source === target.
    if (event.source !== target) return;
    const data = event.data as Partial<PortMessage> | null;
    if (!data || data.type !== PORT_MESSAGE_TYPE || data.channel !== channel) return;
    const [port] = event.ports;
    if (!port) return;
    const parsed = portChannels[channel].safeParse(data.payload);
    if (!parsed.success) {
      port.close();
      return;
    }
    listener(parsed.data as PortPayload<C>, port);
  };
  target.addEventListener('message', onMessage);
  return () => target.removeEventListener('message', onMessage);
}

/** Channels only the preload may call. BoafodeskApi.invoke refuses them. */
export const preloadOnlyChannels: ReadonlySet<InvokeChannel> = new Set(['file:grantDropped']);

export type InvokeChannel = keyof typeof invokeChannels;
export type EventChannel = keyof typeof eventChannels;

export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof invokeChannels)[C]['request']>;
export type InvokeResponse<C extends InvokeChannel> = z.output<
  (typeof invokeChannels)[C]['response']
>;
export type EventPayload<C extends EventChannel> = z.output<(typeof eventChannels)[C]>;

export function isInvokeChannel(value: unknown): value is InvokeChannel {
  return typeof value === 'string' && Object.hasOwn(invokeChannels, value);
}

export function isEventChannel(value: unknown): value is EventChannel {
  return typeof value === 'string' && Object.hasOwn(eventChannels, value);
}

/** The API the preload script exposes on `window.boafodesk`. */
export interface BoafodeskApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeRequest<C> extends void ? [] : [request: InvokeRequest<C>]
  ): Promise<InvokeResponse<C>>;
  /** Subscribes to a main-to-renderer event. Returns an unsubscribe function. */
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void;
  /** The id of the window this renderer runs in. */
  readonly windowId: number;
  readonly platform: string;
  /**
   * Grants access to files the user dropped on the window and returns their
   * paths. Only real dropped File objects have a path, so a page cannot use
   * this to reach other files.
   */
  grantDroppedFiles(files: readonly File[]): Promise<string[]>;
}

const USER_FACING = Symbol.for('boafodesk.userFacingError');

/**
 * An error whose message is written for the user. The IPC router passes its
 * message to the renderer; every other error becomes a fixed text. Never put
 * paths, host keys, secrets or file contents in the message.
 */
export class UserFacingError extends Error {
  readonly [USER_FACING] = true;

  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

/** True for a UserFacingError, or one of its subclasses, from any copy of this module. */
export function isUserFacingError(error: unknown): error is UserFacingError {
  return (
    error instanceof Error &&
    (error as unknown as Partial<Record<symbol, unknown>>)[USER_FACING] === true
  );
}

/** The fixed message a renderer gets when a handler fails for another reason. */
export function ipcFailureMessage(channel: string): string {
  return `Request failed for ${channel}`;
}

/** The fixed message a renderer gets when a request does not match its schema. */
export function ipcInvalidMessage(channel: string): string {
  return `Invalid request for ${channel}`;
}

const FIXED_MESSAGE = /^(?:Request failed|Invalid request) for \S+$/;
const ELECTRON_PREFIX = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;

/** The message of an `invoke` error without the prefix Electron adds to it. */
export function ipcErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return raw.replace(ELECTRON_PREFIX, '').trim();
}

/**
 * The text to show for an error from `invoke`, or null when main only sent
 * one of its fixed messages and the caller should show its own wording.
 */
export function userMessageOf(error: unknown): string | null {
  const message = ipcErrorText(error);
  if (message === '' || FIXED_MESSAGE.test(message)) return null;
  return message;
}
