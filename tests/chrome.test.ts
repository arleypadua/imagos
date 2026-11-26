import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  resolveChrome,
  CHROME_TAB_LIMIT_HOOK_SOURCE,
  buildChromeTabLimitSettings,
} from '../src/runners/chrome.js';
import { buildClaudeArgs, ClaudeRunner } from '../src/runners/claude.js';
import { AutoPilotConfigSchema } from '../src/config/schema.js';
import type { TaskContext } from '../src/types/index.js';

const withLabels = (...names: string[]) => ({ labels: names.map((name) => ({ name })) });

describe('resolveChrome', () => {
  it('is off by default', () => {
    expect(resolveChrome(withLabels('ready-for-agent'))).toBe(false);
    expect(resolveChrome(withLabels('ready-for-agent'), AutoPilotConfigSchema.parse({}).chrome)).toBe(false);
  });

  it('turns on for an issue with the chrome label, in any case', () => {
    expect(resolveChrome(withLabels('ready-for-agent', 'runner:claude:chrome'))).toBe(true);
    expect(resolveChrome(withLabels('Runner:Claude:Chrome'))).toBe(true);
  });

  it('turns on for every task when the configured default is on', () => {
    expect(resolveChrome(withLabels('ready-for-agent'), { default: true })).toBe(true);
  });

  it('lets the disable label opt an issue out, even when it also has the enable label', () => {
    expect(resolveChrome(withLabels('runner:claude:no-chrome'), { default: true })).toBe(false);
    expect(resolveChrome(withLabels('runner:claude:chrome', 'runner:claude:no-chrome'))).toBe(false);
  });

  it('uses custom label names from the config', () => {
    const config = { default: false, label: 'browser', disableLabel: 'no-browser' };
    expect(resolveChrome(withLabels('browser'), config)).toBe(true);
    expect(resolveChrome(withLabels('runner:claude:chrome'), config)).toBe(false);
    expect(resolveChrome(withLabels('no-browser'), { ...config, default: true })).toBe(false);
  });

  it('handles issues without labels', () => {
    expect(resolveChrome({ labels: undefined as any })).toBe(false);
  });
});

describe('buildClaudeArgs', () => {
  it('passes --no-chrome unless the task has Chrome', () => {
    expect(buildClaudeArgs('do it')).toEqual(['-p', 'do it', '--dangerously-skip-permissions', '--no-chrome']);
    expect(buildClaudeArgs('do it', { chrome: false })).toContain('--no-chrome');
  });

  it('passes --chrome when the task has Chrome', () => {
    const args = buildClaudeArgs('do it', { chrome: true });
    expect(args).toContain('--chrome');
    expect(args).not.toContain('--no-chrome');
  });

  it('installs the tab-limit settings only when the task has Chrome', () => {
    expect(buildClaudeArgs('do it', { chrome: true, chromeSettings: '{"hooks":{}}' })).toEqual([
      '-p',
      'do it',
      '--dangerously-skip-permissions',
      '--chrome',
      '--settings',
      '{"hooks":{}}',
    ]);
    expect(buildClaudeArgs('do it', { chrome: false, chromeSettings: '{"hooks":{}}' })).not.toContain('--settings');
  });

  it('keeps the Chrome flag when resuming a session', () => {
    expect(buildClaudeArgs('go on', { chrome: true, resumeSessionId: 'abc' })).toEqual([
      '--resume',
      'abc',
      '-p',
      'go on',
      '--dangerously-skip-permissions',
      '--chrome',
    ]);
  });
});

describe('Claude prompt with Chrome', () => {
  const context = (chrome?: boolean): TaskContext => ({
    issue: {
      number: 7,
      title: 'Check the dashboard',
      body: 'Open the dashboard and verify the chart.',
      state: 'OPEN',
      labels: [{ name: 'ready-for-agent' }],
      url: 'https://github.com/owner/repo/issues/7',
      createdAt: '2026-11-26T10:00:00Z',
      updatedAt: '2026-11-26T10:00:00Z',
    },
    kind: 'standalone',
    worktreePath: '/tmp/worktree',
    branchName: 'agent/issue-7',
    baseBranch: 'main',
    chrome,
    chromeMaxTabs: 3,
  });

  it('tells the agent it has Claude in Chrome only when the task has it', () => {
    const runner = new ClaudeRunner();
    expect(runner.buildPrompt(context(true))).toContain('### Browser (Claude in Chrome)');
    expect(runner.buildPrompt(context(true))).toContain('`mcp__claude-in-chrome__*`');
    expect(runner.buildPrompt(context(true))).toContain('close every tab you opened');
    expect(runner.buildPrompt(context(true))).toContain('at most 3 tabs open');
    expect(runner.buildPrompt(context(false))).not.toContain('Claude in Chrome');
    expect(runner.buildPrompt(context())).not.toContain('Claude in Chrome');
  });
});

describe('Chrome tab-limit hook', () => {
  let dir: string;
  let hookPath: string;
  let counterFile: string;

  const callHook = (toolName: string, max = 2, event = 'PreToolUse') => {
    const res = spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ hook_event_name: event, tool_name: toolName, tool_input: {} }),
      env: { ...process.env, IMAGOS_CHROME_TAB_FILE: counterFile, IMAGOS_CHROME_MAX_TABS: String(max) },
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    return res.stdout ? JSON.parse(res.stdout).hookSpecificOutput : undefined;
  };
  const openTabs = () => Number(fs.readFileSync(counterFile, 'utf8'));
  const create = 'mcp__claude-in-chrome__tabs_create_mcp';
  const close = 'mcp__claude-in-chrome__tabs_close_mcp';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagos-hook-test-'));
    hookPath = path.join(dir, 'tab-limit.cjs');
    counterFile = path.join(dir, 'open-tabs');
    fs.writeFileSync(hookPath, CHROME_TAB_LIMIT_HOOK_SOURCE);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('allows tabs up to the limit and refuses the next one', () => {
    expect(callHook(create)).toBeUndefined();
    expect(callHook(create)).toBeUndefined();
    expect(openTabs()).toBe(2);

    const denied = callHook(create);
    expect(denied.permissionDecision).toBe('deny');
    expect(denied.permissionDecisionReason).toContain('at most 2 Chrome tabs');
    expect(openTabs()).toBe(2);
  });

  it('frees a slot when the agent closes a tab', () => {
    callHook(create);
    callHook(create);
    expect(callHook(close)).toBeUndefined();
    expect(openTabs()).toBe(1);
    expect(callHook(create)).toBeUndefined();
    expect(openTabs()).toBe(2);
  });

  it('gives the slot back when creating the tab fails', () => {
    callHook(create);
    callHook(create);
    expect(callHook(create, 2, 'PostToolUseFailure')).toBeUndefined();
    expect(openTabs()).toBe(1);
    expect(callHook(create)).toBeUndefined();
  });

  it('never counts below zero', () => {
    callHook(close);
    expect(openTabs()).toBe(0);
  });

  it('builds settings that run the hook for tab creation and closing', () => {
    const settings = JSON.parse(buildChromeTabLimitSettings('/usr/bin/node', '/tmp/a b/tab-limit.cjs'));
    const entry = settings.hooks.PreToolUse[0];
    expect(entry.matcher).toBe(`${create}|${close}`);
    expect(entry.hooks[0].command).toBe('"/usr/bin/node" "/tmp/a b/tab-limit.cjs"');
    expect(settings.hooks.PostToolUseFailure[0].matcher).toBe(create);
  });
});
