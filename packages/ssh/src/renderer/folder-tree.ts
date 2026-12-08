import type { SshProfile } from '@boafodesk/contracts';

export interface FolderNode {
  readonly type: 'folder';
  readonly name: string;
  /** Full folder path, segments joined with "/". */
  readonly path: string;
  readonly children: readonly SessionNode[];
}

export interface ProfileNode {
  readonly type: 'profile';
  readonly profile: SshProfile;
}

export type SessionNode = FolderNode | ProfileNode;

/** One visible row of the tree, with what the ARIA tree roles need. */
export interface TreeRow {
  readonly node: SessionNode;
  /** 1-based nesting level. */
  readonly level: number;
  /** Position among the siblings, 1-based. */
  readonly position: number;
  readonly setSize: number;
}

/** Splits a folder value like "work/prod/" into clean segments. */
export function folderSegments(folder: string): string[] {
  return folder
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '');
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

interface MutableFolder {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  profiles: SshProfile[];
}

function finish(folder: MutableFolder): SessionNode[] {
  const folders = [...folder.folders.values()]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((child): FolderNode => ({
      type: 'folder',
      name: child.name,
      path: child.path,
      children: finish(child),
    }));
  const profiles = [...folder.profiles]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((profile): ProfileNode => ({ type: 'profile', profile }));
  return [...folders, ...profiles];
}

/** Groups profiles by their "/"-separated folder. Folders come first, each level sorted by name. */
export function buildSessionTree(profiles: readonly SshProfile[]): SessionNode[] {
  const root: MutableFolder = { name: '', path: '', folders: new Map(), profiles: [] };
  for (const profile of profiles) {
    let current = root;
    for (const segment of folderSegments(profile.folder)) {
      let next = current.folders.get(segment);
      if (!next) {
        next = {
          name: segment,
          path: current.path === '' ? segment : `${current.path}/${segment}`,
          folders: new Map(),
          profiles: [],
        };
        current.folders.set(segment, next);
      }
      current = next;
    }
    current.profiles.push(profile);
  }
  return finish(root);
}

/** The rows to show, skipping the children of folders that are not expanded. */
export function visibleRows(
  tree: readonly SessionNode[],
  expanded: ReadonlySet<string>,
): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (nodes: readonly SessionNode[], level: number): void => {
    nodes.forEach((node, index) => {
      rows.push({ node, level, position: index + 1, setSize: nodes.length });
      if (node.type === 'folder' && expanded.has(node.path)) walk(node.children, level + 1);
    });
  };
  walk(tree, 1);
  return rows;
}

/** Paths of every folder in the tree. */
export function allFolderPaths(tree: readonly SessionNode[]): string[] {
  const paths: string[] = [];
  for (const node of tree) {
    if (node.type === 'folder') paths.push(node.path, ...allFolderPaths(node.children));
  }
  return paths;
}

/** A short line that identifies a profile, "user@host:port". */
export function profileSummary(profile: SshProfile): string {
  const user = profile.username ? `${profile.username}@` : '';
  const host = profile.host.includes(':') ? `[${profile.host}]` : profile.host;
  return `${user}${host}:${profile.port}`;
}
