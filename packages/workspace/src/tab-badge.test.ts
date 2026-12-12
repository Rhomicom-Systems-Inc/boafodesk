import { describe, expect, it } from 'vitest';
import { tabBadgeLabel } from './tab-badge';

describe('tabBadgeLabel', () => {
  it('maps built-in workbench tab kinds to compact badges', () => {
    expect(tabBadgeLabel('markdown', 'Untitled.md')).toBe('MD');
    expect(tabBadgeLabel('terminal', 'zsh')).toBe('>_');
    expect(tabBadgeLabel('ssh', 'prod-web')).toBe('SSH');
    expect(tabBadgeLabel('ssh-profile', 'SSH Profile')).toBe('SSH');
    expect(tabBadgeLabel('transfer', 'File Transfer')).toBe('SFTP');
    expect(tabBadgeLabel('dashboard', 'Speed Test')).toBe('NET');
    expect(tabBadgeLabel('scanner', 'IP Scanner')).toBe('IP');
    expect(tabBadgeLabel('vnc', 'Lab desktop')).toBe('VNC');
    expect(tabBadgeLabel('api-request', 'New request')).toBe('API');
    expect(tabBadgeLabel('api-spec', 'Weather API')).toBe('SPEC');
    expect(tabBadgeLabel('settings', 'Settings')).toBe('SET');
    expect(tabBadgeLabel('text', 'Scratch')).toBe('TXT');
    expect(tabBadgeLabel(undefined, 'Anything')).toBe('TAB');
  });

  it('derives file extension badges for code tabs and falls back to CODE', () => {
    expect(tabBadgeLabel('code', 'controller.ts')).toBe('TS');
    expect(tabBadgeLabel('code', 'Workbench.tsx')).toBe('TS');
    expect(tabBadgeLabel('code', 'index.mjs')).toBe('JS');
    expect(tabBadgeLabel('code', 'package.json')).toBe('{}');
    expect(tabBadgeLabel('code', 'workbench.css')).toBe('CSS');
    expect(tabBadgeLabel('code', 'ci.yaml')).toBe('YML');
    expect(tabBadgeLabel('code', 'deploy.sh')).toBe('SH');
    expect(tabBadgeLabel('code', 'script.lua')).toBe('LUA');
    expect(tabBadgeLabel('code', 'Untitled')).toBe('CODE');
    expect(tabBadgeLabel('code', '.gitignore')).toBe('CODE');
  });
});
