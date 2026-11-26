import type { ChromeConfig, GitHubIssue } from '../types/index.js';

/** Follows the `runner:<name>` convention, so the label also routes the task to the Claude runner. */
export const DEFAULT_CHROME_LABEL = 'runner:claude:chrome';
export const DEFAULT_NO_CHROME_LABEL = 'runner:claude:no-chrome';

/**
 * Whether the agent working on `issue` gets Claude in Chrome. The issue's labels win over the configured
 * default: the disable label turns Chrome off, the enable label turns it on, and when both are present the
 * disable label wins. Without either label the task follows `config.default`, which is off unless configured.
 */
export function resolveChrome(issue: Pick<GitHubIssue, 'labels'>, config?: Partial<ChromeConfig>): boolean {
  const enableLabel = (config?.label ?? DEFAULT_CHROME_LABEL).toLowerCase();
  const disableLabel = (config?.disableLabel ?? DEFAULT_NO_CHROME_LABEL).toLowerCase();
  const labels = (issue.labels ?? []).map((l) => l.name.toLowerCase());

  if (labels.includes(disableLabel)) return false;
  if (labels.includes(enableLabel)) return true;
  return config?.default ?? false;
}

/**
 * The label edits that allow (`enabled`) or disallow Chrome on one issue. Allowing adds the enable label and
 * drops the disable label. Disallowing drops the enable label, and adds the disable label only when Chrome
 * is on by default, since otherwise no label already means no Chrome.
 */
export function chromeLabelChanges(
  enabled: boolean,
  config?: Partial<ChromeConfig>
): { add: string[]; remove: string[] } {
  const enableLabel = config?.label ?? DEFAULT_CHROME_LABEL;
  const disableLabel = config?.disableLabel ?? DEFAULT_NO_CHROME_LABEL;
  if (enabled) return { add: [enableLabel], remove: [disableLabel] };
  return config?.default ? { add: [disableLabel], remove: [enableLabel] } : { add: [], remove: [enableLabel] };
}

export const DEFAULT_CHROME_MAX_TABS = 5;

const TABS_CREATE_TOOL = 'mcp__claude-in-chrome__tabs_create_mcp';
const TABS_CLOSE_TOOL = 'mcp__claude-in-chrome__tabs_close_mcp';

/**
 * The hook that caps how many tabs one agent run keeps open. It counts tabs created minus tabs closed in
 * `IMAGOS_CHROME_TAB_FILE`: before a tab is created it reserves a slot, or refuses the tab once
 * `IMAGOS_CHROME_MAX_TABS` are open and tells the agent to close or reuse one; a creation that then fails
 * gives its slot back. Reserving up front also holds when the agent creates several tabs in one turn.
 * Plain CommonJS so it runs under any `node`, from `dist` or from `tsx`.
 */
export const CHROME_TAB_LIMIT_HOOK_SOURCE = `const fs = require('fs');
let input = '';
process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const file = process.env.IMAGOS_CHROME_TAB_FILE;
  const max = Number(process.env.IMAGOS_CHROME_MAX_TABS);
  if (!file || !(max > 0)) return;
  let toolName = '';
  let event = 'PreToolUse';
  try {
    const parsed = JSON.parse(input);
    toolName = parsed.tool_name || '';
    event = parsed.hook_event_name || event;
  } catch {}
  let open = 0;
  try { open = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {}
  const freeSlot = () => fs.writeFileSync(file, String(Math.max(0, open - 1)));
  if (event === 'PostToolUseFailure') {
    if (toolName === ${JSON.stringify(TABS_CREATE_TOOL)}) freeSlot();
    return;
  }
  if (toolName === ${JSON.stringify(TABS_CLOSE_TOOL)}) {
    freeSlot();
    return;
  }
  if (toolName !== ${JSON.stringify(TABS_CREATE_TOOL)}) return;
  if (open >= max) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Tab limit reached: this task may keep at most ' + max + ' Chrome tabs open. Close a tab you opened (tabs_close_mcp) or reuse one with navigate.',
    } }));
    return;
  }
  fs.writeFileSync(file, String(open + 1));
});
`;

/** The `--settings` JSON that installs the tab-limit hook, run by `nodePath` from `hookPath`. */
export function buildChromeTabLimitSettings(nodePath: string, hookPath: string): string {
  const command = `${JSON.stringify(nodePath)} ${JSON.stringify(hookPath)}`;
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: `${TABS_CREATE_TOOL}|${TABS_CLOSE_TOOL}`, hooks: [{ type: 'command', command }] }],
      PostToolUseFailure: [{ matcher: TABS_CREATE_TOOL, hooks: [{ type: 'command', command }] }],
    },
  });
}
