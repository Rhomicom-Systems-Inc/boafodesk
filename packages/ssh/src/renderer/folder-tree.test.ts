import { describe, expect, it } from 'vitest';
import { sshProfileSchema, type SshProfile } from '@boafodesk/contracts';
import {
  allFolderPaths,
  buildSessionTree,
  folderSegments,
  profileSummary,
  visibleRows,
} from './folder-tree';

function profile(name: string, folder = '', host = 'h'): SshProfile {
  return sshProfileSchema.parse({ id: `${folder}/${name}`, name, folder, host });
}

describe('folderSegments', () => {
  it('drops empty segments and trims', () => {
    expect(folderSegments('/work//prod/ ')).toEqual(['work', 'prod']);
    expect(folderSegments('')).toEqual([]);
  });
});

describe('buildSessionTree', () => {
  it('groups by folder with folders first and names sorted', () => {
    const tree = buildSessionTree([
      profile('zeta'),
      profile('beta', 'work'),
      profile('alpha', 'work/prod'),
      profile('Alpha'),
      profile('gamma', 'archive'),
    ]);
    expect(
      tree.map((node) => (node.type === 'folder' ? `dir:${node.name}` : node.profile.name)),
    ).toEqual(['dir:archive', 'dir:work', 'Alpha', 'zeta']);
    const work = tree[1];
    if (work?.type !== 'folder') throw new Error('expected a folder');
    expect(work.path).toBe('work');
    expect(
      work.children.map((node) => (node.type === 'folder' ? node.path : node.profile.name)),
    ).toEqual(['work/prod', 'beta']);
  });

  it('treats a folder of only separators as the top level', () => {
    const tree = buildSessionTree([profile('a', '//')]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.type).toBe('profile');
  });

  it('returns an empty tree for no profiles', () => {
    expect(buildSessionTree([])).toEqual([]);
  });
});

describe('visibleRows', () => {
  const tree = buildSessionTree([profile('a', 'work'), profile('b', 'work/prod'), profile('c')]);

  it('hides children of collapsed folders', () => {
    const rows = visibleRows(tree, new Set());
    expect(rows.map((row) => row.level)).toEqual([1, 1]);
  });

  it('shows children with level, position and set size', () => {
    const rows = visibleRows(tree, new Set(['work']));
    expect(rows.map((row) => [row.level, row.position, row.setSize])).toEqual([
      [1, 1, 2],
      [2, 1, 2],
      [2, 2, 2],
      [1, 2, 2],
    ]);
  });

  it('lists every folder path', () => {
    expect(allFolderPaths(tree)).toEqual(['work', 'work/prod']);
  });
});

describe('profileSummary', () => {
  it('writes user, host and port', () => {
    expect(profileSummary({ ...profile('a'), username: 'me', port: 2222 })).toBe('me@h:2222');
    expect(profileSummary({ ...profile('a', '', '::1') })).toBe('[::1]:22');
  });
});
