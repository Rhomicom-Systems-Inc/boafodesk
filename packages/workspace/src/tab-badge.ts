const CODE_EXTENSION_BADGES: Readonly<Record<string, string>> = {
  ts: 'TS',
  tsx: 'TS',
  mts: 'TS',
  cts: 'TS',
  js: 'JS',
  jsx: 'JS',
  mjs: 'JS',
  cjs: 'JS',
  json: '{}',
  jsonc: '{}',
  css: 'CSS',
  scss: 'CSS',
  less: 'CSS',
  yml: 'YML',
  yaml: 'YML',
  html: 'HTML',
  htm: 'HTML',
  py: 'PY',
  sh: 'SH',
  bash: 'SH',
  zsh: 'SH',
  rs: 'RS',
  go: 'GO',
  sql: 'SQL',
  md: 'MD',
  markdown: 'MD',
  xml: 'XML',
  svg: 'SVG',
  toml: 'TOML',
  ini: 'INI',
  txt: 'TXT',
};

const KIND_BADGES: Readonly<Record<string, string>> = {
  markdown: 'MD',
  terminal: '>_',
  ssh: 'SSH',
  'ssh-profile': 'SSH',
  transfer: 'SFTP',
  dashboard: 'NET',
  scanner: 'IP',
  vnc: 'VNC',
  'api-request': 'API',
  'api-spec': 'SPEC',
  settings: 'SET',
  text: 'TXT',
};

function codeBadgeFromTitle(title: string): string {
  const clean = title.trim().replace(/^\*\s*/, '');
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return 'CODE';
  const ext = clean.slice(dot + 1).toLowerCase();
  const mapped = CODE_EXTENSION_BADGES[ext];
  if (mapped) return mapped;
  return /^[a-z0-9]{1,4}$/.test(ext) ? ext.toUpperCase() : 'CODE';
}

/** Compact uppercase badge label shown inside each tab pill. */
export function tabBadgeLabel(kindId: string | undefined, title: string): string {
  if (!kindId) return 'TAB';
  if (kindId === 'code') return codeBadgeFromTitle(title);
  return KIND_BADGES[kindId] ?? 'TAB';
}
