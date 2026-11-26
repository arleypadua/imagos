import { describe, it, expect, beforeEach } from 'vitest';
import { RemoteControlManager } from '../src/remote/manager.js';
import { AgentEventBus } from '../src/events/bus.js';
import { parseActionCallbackData } from '../src/remote/navigation.js';
import { chromeLabelChanges } from '../src/runners/chrome.js';
import { RunnerFacade } from '../src/runners/facade.js';
import type {
  ActionContext,
  InteractiveAction,
  RemoteActionController,
  RemoteControlProvider,
  RemoteMessageOptions,
} from '../src/remote/types.js';

type Handler = (action: string, payload: string, userId: number, context?: ActionContext) => Promise<void>;
type CommandHandler = (args: string[], userId: number, context?: ActionContext) => Promise<void>;

class FakeProvider implements RemoteControlProvider {
  public readonly name = 'fake';
  public sent: Array<{ text: string; options?: RemoteMessageOptions }> = [];
  private actions = new Map<string, Handler>();
  private commands = new Map<string, CommandHandler>();
  async start() {}
  async stop() {}
  async sendMessage(text: string, options?: RemoteMessageOptions) {
    this.sent.push({ text, options });
    return { messageId: 100 + this.sent.length };
  }
  async editMessage() {}
  onAction(prefix: string, handler: Handler) {
    this.actions.set(prefix, handler);
  }
  onCommand(command: string, handler: CommandHandler) {
    this.commands.set(command, handler);
  }
  async tap(payload: string) {
    for (const [prefix, handler] of this.actions) {
      if (payload.startsWith(prefix)) return handler(prefix, payload, 1, { messageId: 7, chatId: 9 });
    }
    throw new Error(`no handler for ${payload}`);
  }
  async command(name: string, args: string[] = []) {
    await this.commands.get(name)!(args, 1, { chatId: 9 });
  }
}

const payloads = (actions?: InteractiveAction[][]) => (actions ?? []).flat().map((b) => b.payload);

describe('chromeLabelChanges', () => {
  it('allowing adds the Chrome label and drops the opt-out label', () => {
    expect(chromeLabelChanges(true)).toEqual({ add: ['runner:claude:chrome'], remove: ['runner:claude:no-chrome'] });
  });

  it('disallowing only drops the Chrome label when Chrome is off by default', () => {
    expect(chromeLabelChanges(false)).toEqual({ add: [], remove: ['runner:claude:chrome'] });
  });

  it('disallowing adds the opt-out label when Chrome is on by default', () => {
    expect(chromeLabelChanges(false, { default: true })).toEqual({
      add: ['runner:claude:no-chrome'],
      remove: ['runner:claude:chrome'],
    });
  });
});

describe('runner label with a capability', () => {
  it('routes runner:claude:chrome to the Claude runner', () => {
    const facade = new RunnerFacade({ defaultRunner: 'agy' });
    const issue = { labels: [{ name: 'runner:claude:chrome' }] } as any;
    expect(facade.resolveRunnerName(issue)).toBe('claude');
  });
});

describe('Chrome toggle over remote control', () => {
  let provider: FakeProvider;
  let chrome: Map<number, boolean>;
  let setCalls: Array<[number, boolean]>;
  let manager: RemoteControlManager;

  beforeEach(() => {
    provider = new FakeProvider();
    chrome = new Map([[42, false]]);
    setCalls = [];
    const controller: RemoteActionController = {
      replyToNeedsInfo: async () => {},
      resumeQuota: () => {},
      pauseTask: async () => ({ success: true, message: 'ok' }),
      resumeTask: async () => ({ success: true, message: 'ok' }),
      setTargetSpecs: () => {},
      getStatusSummary: () => ({}),
      getIssueState: () => 'idle',
      getInspectSummary: async (n) => `*Issue #${n}*`,
      getChromeState: (n) => chrome.get(n),
      setChrome: async (n, enabled) => {
        setCalls.push([n, enabled]);
        chrome.set(n, enabled);
        return { success: true, message: `Chrome ${enabled ? 'allowed' : 'disallowed'} on #${n} on its next run.` };
      },
    };
    manager = new RemoteControlManager({
      provider,
      repository: 'o/code',
      defaultChatId: 9,
      eventBus: new AgentEventBus(),
      actionController: controller,
    });
  });

  it('parses the chrome actions', () => {
    expect(parseActionCallbackData('v1:a:chrome:42')).toEqual({ action: 'chrome', issueNumber: 42 });
    expect(parseActionCallbackData('v1:a:nochrome:42')).toEqual({ action: 'nochrome', issueNumber: 42 });
  });

  it('offers Allow Chrome on a needs-info notification and applies it when tapped', async () => {
    await manager.sendNeedsInfo({ issueNumber: 42, issueTitle: 'Check console', question: 'I need Chrome to log in.' } as any);
    expect(payloads(provider.sent.at(-1)!.options?.actions)).toContain('v1:a:chrome:42');

    await provider.tap('v1:a:chrome:42');
    expect(setCalls).toEqual([[42, true]]);
    const after = provider.sent.at(-1)!;
    expect(after.text).toContain('Chrome allowed on #42');
    expect(payloads(after.options?.actions)).toContain('v1:a:nochrome:42');
  });

  it('/chrome flips the setting, and on/off set it explicitly', async () => {
    await provider.command('chrome', ['42']);
    await provider.command('chrome', ['#42', 'off']);
    await provider.command('chrome', ['42', 'on']);
    expect(setCalls).toEqual([
      [42, true],
      [42, false],
      [42, true],
    ]);
  });

  it('/chrome without an issue number explains its usage', async () => {
    await provider.command('chrome', []);
    expect(provider.sent.at(-1)!.text).toContain('/chrome <issue> [on|off]');
    expect(setCalls).toEqual([]);
  });

  it('shows no Chrome button for an issue whose state is unknown', async () => {
    await provider.tap('v1:n:inspect:99');
    expect(payloads(provider.sent.at(-1)?.options?.actions).some((p) => p.includes('chrome'))).toBe(false);
  });
});
