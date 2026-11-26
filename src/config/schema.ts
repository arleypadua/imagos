import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import type { AutoPilotConfig } from '../types/index.js';
import { DEFAULT_FIVE_HOUR_THRESHOLD, DEFAULT_WEEKLY_THRESHOLD } from '../quota/types.js';
import { DEFAULT_CHROME_LABEL, DEFAULT_CHROME_MAX_TABS, DEFAULT_NO_CHROME_LABEL } from '../runners/chrome.js';

export const AgyRunnerConfigSchema = z.object({
  model: z.string().optional(),
  effort: z.string().optional(),
  printTimeout: z.string().optional(),
});

export const RunnerConfigSchema = z
  .object({
    agy: AgyRunnerConfigSchema.optional(),
  })
  .passthrough();

export const TelegramNotificationsConfigSchema = z.object({
  needsInfo: z.boolean().default(true),
  quotaPaused: z.boolean().default(true),
  taskCompleted: z.boolean().default(true),
  specCompleted: z.boolean().default(true),
});

export const TelegramRepoConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    bot: z.string().optional(),
    botTokenEnv: z.string().default('TELEGRAM_BOT_TOKEN'),
    allowedChatIds: z.array(z.union([z.number().int(), z.string()])).optional(),
    allowedUserIds: z.array(z.number().int()).optional(),
    defaultChatId: z.union([z.number().int(), z.string()]).optional(),
    notifications: TelegramNotificationsConfigSchema.default({}),
  })
  .passthrough();

export const TelegramRemoteConfigSchema = z
  .object({
    bot: z.string().optional(),
    botTokenEnv: z.string().default('TELEGRAM_BOT_TOKEN'),
    allowedChatIds: z.array(z.union([z.number().int(), z.string()])).optional(),
    allowedUserIds: z.array(z.number().int()).optional(),
    defaultChatId: z.union([z.number().int(), z.string()]).optional(),
    notifications: TelegramNotificationsConfigSchema.default({}),
  })
  .passthrough();

export const RemoteControlConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: z.enum(['telegram', 'slack', 'discord']).default('telegram'),
    telegram: TelegramRemoteConfigSchema.default({}),
  })
  .default({});

export const REPOSITORY_PATTERN = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

export const AutoPilotConfigSchema = z.object({
  repository: z
    .string()
    .regex(REPOSITORY_PATTERN, 'Repository must be in "owner/repo" format')
    .optional(),
  issueRepository: z
    .string()
    .regex(REPOSITORY_PATTERN, 'Issue repository must be in "owner/repo" format')
    .optional(),
  targetSpec: z.union([z.number().int(), z.array(z.number().int())]).optional(),
  targetSpecs: z.array(z.number().int()).optional(),
  baseBranch: z.string().default('main'),
  maxConcurrency: z.number().int().min(1).default(2),
  maxAutoNudges: z.number().int().min(0).default(2),
  maxRetriesOnFailure: z.number().int().min(0).default(2),
  maxAutoRetries: z.number().int().min(0).optional(),
  pollIntervalSeconds: z.number().int().min(5).default(30),
  extraPrompt: z.string().optional(),
  runner: z.enum(['claude', 'agy', 'pi', 'custom']).default('claude'),
  runnerConfig: RunnerConfigSchema.optional(),
  allowedProviders: z.array(z.string()).optional(),
  allowedRunners: z.array(z.string()).optional(),
  customRunnerCommand: z.string().optional(),
  chrome: z
    .object({
      default: z.boolean().default(false),
      label: z.string().default(DEFAULT_CHROME_LABEL),
      disableLabel: z.string().default(DEFAULT_NO_CHROME_LABEL),
      maxTabs: z.number().int().min(1).default(DEFAULT_CHROME_MAX_TABS),
    })
    .default({}),
  autoMerge: z.boolean().default(true),
  mergeMethod: z.enum(['squash', 'merge', 'rebase']).default('squash'),
  cleanupWorktreeOnClose: z.boolean().default(true),
  telegram: TelegramRepoConfigSchema.optional(),
  remote: RemoteControlConfigSchema.default({}),
  quota: z
    .object({
      pauseOnLimit: z.boolean().default(true),
      utilizationThresholdLimit: z.number().min(0.01).max(1.0).optional(),
      utilizationThreshold: z.number().min(0.01).max(1.0).optional(),
      weeklyThresholdLimit: z.number().min(0.01).max(1.0).optional(),
      tokenCeiling: z.number().int().min(10000).optional(),
      proxyPort: z.number().int().optional().default(9876),
    })
    .transform((val) => {
      const threshold = val.utilizationThresholdLimit ?? val.utilizationThreshold ?? DEFAULT_FIVE_HOUR_THRESHOLD;
      return {
        pauseOnLimit: val.pauseOnLimit,
        utilizationThresholdLimit: threshold,
        utilizationThreshold: threshold,
        weeklyThresholdLimit: val.weeklyThresholdLimit ?? DEFAULT_WEEKLY_THRESHOLD,
        tokenCeiling: val.tokenCeiling,
        proxyPort: val.proxyPort,
      };
    })
    .default({}),
  labels: z
    .object({
      readyForAgent: z.string().default('ready-for-agent'),
      needsInfo: z.string().default('needs-info'),
      readyForHuman: z.string().default('ready-for-human'),
      needsTriage: z.string().default('needs-triage'),
      wontfix: z.string().default('wontfix'),
    })
    .default({}),
});

export * from './credentials.js';

export const DEFAULT_CONFIG: AutoPilotConfig = AutoPilotConfigSchema.parse({});

export function parseSpecsOption(value: string | string[], previous: number[] = []): number[] {
  const values = Array.isArray(value) ? value : [value];
  const results = [...previous];
  for (const val of values) {
    const parts = String(val).split(',');
    for (const part of parts) {
      const num = parseInt(part.trim(), 10);
      if (!isNaN(num) && !results.includes(num)) {
        results.push(num);
      }
    }
  }
  return results;
}

export async function detectRepository(cwd: string = process.cwd()): Promise<string | undefined> {
  try {
    const { stdout } = await execa('git', ['remote', 'get-url', 'origin'], { cwd });
    const url = stdout.trim();
    const match = url.match(/github\.com[:/]([^/]+\/[^/.]+)(\.git)?$/);
    if (match && match[1]) {
      return match[1];
    }
  } catch {
    // Git remote origin may not be configured yet
  }
  return undefined;
}

/**
 * The repository issues are sourced from. Defaults to {@link AutoPilotConfig.repository}, the repository
 * code changes and pull requests land in, unless `issueRepository` points at a separate issue tracker.
 */
export function getIssueRepository(config: Pick<AutoPilotConfig, 'repository' | 'issueRepository'>): string | undefined {
  return config.issueRepository ?? config.repository;
}

/**
 * The issue repository when it differs from the code repository, i.e. when issue references and `gh issue`
 * commands must name it explicitly. `undefined` when issues and code live in the same repository.
 */
export function getExternalIssueRepository(
  config: Pick<AutoPilotConfig, 'repository' | 'issueRepository'>
): string | undefined {
  const { issueRepository, repository } = config;
  if (!issueRepository || issueRepository.toLowerCase() === repository?.toLowerCase()) return undefined;
  return issueRepository;
}

/**
 * Display label for the configured repositories: `owner/code`, or `owner/code ← owner/issues` when issues
 * are sourced from a separate repository.
 */
export function formatRepoLabel(config: Pick<AutoPilotConfig, 'repository' | 'issueRepository'>): string | undefined {
  const externalIssueRepo = getExternalIssueRepository(config);
  return externalIssueRepo ? `${config.repository ?? 'local'} ← ${externalIssueRepo}` : config.repository;
}

export function getConfigPath(cwd: string = process.cwd()): string {
  const dotAutopilotConfig = path.resolve(cwd, '.autopilot', 'config.json');
  const legacyConfig = path.resolve(cwd, 'autopilot.config.json');

  if (fs.existsSync(dotAutopilotConfig)) {
    return dotAutopilotConfig;
  }
  if (fs.existsSync(legacyConfig)) {
    return legacyConfig;
  }
  return dotAutopilotConfig; // Default destination
}

export async function loadConfig(
  customPath?: string,
  cwd: string = process.cwd()
): Promise<AutoPilotConfig> {
  const resolvedPath = customPath ? path.resolve(cwd, customPath) : getConfigPath(cwd);

  let fileConfig: Record<string, unknown> = {};

  if (fs.existsSync(resolvedPath)) {
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf8');
      fileConfig = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Failed to parse configuration file at ${resolvedPath}: ${err}`);
    }
  }

  const parsed = AutoPilotConfigSchema.parse(fileConfig);

  if (parsed.telegram?.enabled) {
    parsed.remote.enabled = true;
  }
  if (parsed.telegram?.bot && !parsed.remote.telegram.bot) {
    parsed.remote.telegram.bot = parsed.telegram.bot;
  }

  if (!parsed.repository) {
    parsed.repository = await detectRepository(cwd);
  }

  return parsed;
}

export function saveConfig(
  config: Partial<AutoPilotConfig>,
  targetPath?: string,
  cwd: string = process.cwd()
): string {
  const dest = targetPath ? path.resolve(cwd, targetPath) : getConfigPath(cwd);
  const parentDir = path.dirname(dest);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  let existing: Record<string, unknown> = {};
  if (fs.existsSync(dest)) {
    try {
      existing = JSON.parse(fs.readFileSync(dest, 'utf8'));
    } catch {}
  }

  const merged = {
    ...existing,
    ...config,
  };

  const serialized = JSON.stringify(merged, null, 2);
  fs.writeFileSync(dest, serialized, 'utf8');
  ensureGitIgnoreRules(cwd);
  return dest;
}

/** The usage limits that can be changed while the daemon runs, as fractions of each window (0.01–1.0). */
export interface QuotaLimits {
  fiveHour?: number;
  weekly?: number;
}

/**
 * Parses a usage limit typed by a person: `90`, `90%` or `0.9` all mean 90% of the window.
 * Returns the limit as a fraction, or `undefined` when it is not a limit between 1% and 100%.
 */
export function parseLimitInput(value: string | number): number | undefined {
  const raw = typeof value === 'number' ? value : parseFloat(String(value).trim().replace(/%$/, ''));
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  const fraction = raw > 1 ? raw / 100 : raw;
  if (fraction < 0.01 || fraction > 1) return undefined;
  return Math.round(fraction * 100) / 100;
}

/**
 * Writes usage limits into the `quota` section of the saved config, keeping every other key in the file.
 */
export function saveQuotaLimits(limits: QuotaLimits, targetPath?: string, cwd: string = process.cwd()): string {
  const dest = targetPath ? path.resolve(cwd, targetPath) : getConfigPath(cwd);
  let existing: Record<string, any> = {};
  if (fs.existsSync(dest)) {
    try {
      existing = JSON.parse(fs.readFileSync(dest, 'utf8'));
    } catch (err) {
      throw new Error(`Failed to parse configuration file at ${dest}: ${err}`);
    }
  }
  const quota: Record<string, unknown> = { ...(existing.quota ?? {}) };
  if (limits.fiveHour !== undefined) {
    quota.utilizationThresholdLimit = limits.fiveHour;
    delete quota.utilizationThreshold;
  }
  if (limits.weekly !== undefined) quota.weeklyThresholdLimit = limits.weekly;
  return saveConfig({ quota } as any, dest, cwd);
}

/** Reads the usage limits from the saved config, filling in the defaults for those not set. */
export function readQuotaLimits(targetPath?: string, cwd: string = process.cwd()): Required<QuotaLimits> {
  const dest = targetPath ? path.resolve(cwd, targetPath) : getConfigPath(cwd);
  let quotaRaw: Record<string, unknown> = {};
  if (fs.existsSync(dest)) {
    const raw = JSON.parse(fs.readFileSync(dest, 'utf8'));
    quotaRaw = raw?.quota ?? {};
  }
  const parsed = AutoPilotConfigSchema.shape.quota.parse(quotaRaw);
  return { fiveHour: parsed.utilizationThresholdLimit, weekly: parsed.weeklyThresholdLimit };
}

export function ensureGitIgnoreRules(cwd: string = process.cwd()): void {
  const gitignorePath = path.resolve(cwd, '.gitignore');
  const ruleBlock = `\n# Agent Auto-Pilot runtime state & worktrees\n.autopilot/*\n!.autopilot/config.json\n`;

  if (fs.existsSync(gitignorePath)) {
    const content = fs.readFileSync(gitignorePath, 'utf8');
    if (!content.includes('.autopilot/*')) {
      fs.appendFileSync(gitignorePath, ruleBlock, 'utf8');
    }
  } else {
    fs.writeFileSync(gitignorePath, ruleBlock, 'utf8');
  }
}
