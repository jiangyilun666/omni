/**
 * The workspace store.
 *
 * Deliberately framework-free: state transitions happen here, React only reads a
 * version counter. That keeps every rule in the spec testable in plain Node
 * (`tests/*.test.ts`) instead of only through the DOM, which is what makes the
 * §14.3 matrix enforceable.
 */
import type {
  Agent,
  AppSettings,
  Approval,
  Attachment,
  ApprovalRule,
  ApprovalSnapshot,
  AuditEvent,
  ChatAction,
  Backup,
  Shortcut,
  ShortcutError,
  ConnectorService,
  Credential,
  DiagnosticPackage,
  Flow,
  FlowRun,
  FlowStep,
  LocalAttachmentMeta,
  Memory,
  Message,
  Model,
  NetworkExit,
  Notification,
  RiskLevel,
  Session,
  Skill,
  Step,
  Task,
  TaskStatus,
  User,
} from '../types';
import type { SendResult } from '../machines/engine';
import { BackupError, buildBackupSnapshot, openBackup, sealBackup, type BackupErrorCode } from './backup';
import { buildDigest } from '../chat/digest';
import { fillShortcutPrompt, hasUnfilledPlaceholders } from '../chat/shortcuts';
import { safeAuditVerdict, sanitizeHydratedState, type RecoveryMode } from './hydrate';
import { agentMachine, defaultAgentCtx } from '../machines/agent';
import { approvalMachine, defaultApprovalCtx } from '../machines/approval';
import { flowMachine } from '../machines/flow';
import { parseCron } from '../engine/cron';
import { activeTaskStatuses, defaultTaskCtx, taskMachine, type TaskCtx } from '../machines/task';
import {
  defaultWindowCtx,
  deriveVisibility,
  hasReachableEntry,
  toSessionState,
  windowMachine,
  type WindowCtx,
  type WindowState,
} from '../machines/window';
import { appendAuditEvent, verifyAuditChain, type ChainVerdict } from '../security/audit';
import { actionDef } from '../policy/risk';
import { authorize, type PolicyContext } from '../policy/kernel';
import { describeStep, makePlan, type Plan, type PlannedStep } from '../engine/planner';
import { deterministicProvider, detectIntent, parseIssueCommand, parseIssueLabels, parseIssueThreadCommand, parseNotionDatabase, parseNotionQuery, parsePrCommand, parseQQCommand, parseQQFileCommand, parseQQImageCommand, parseWechatCommand, splitCompoundPrompt, INTENT_BY_ID, INTENTS } from '../engine/intents';
import { LocalAttachmentRegistry, type LocalAttachmentErrorCode } from '../chat/local-attachments';
import { offlineModelPort, type ModelPort } from '../model/port';
import { ConnectorRegistry, type ConnectorResult } from '../connectors/types';
import { verifyGitHubToken } from '../connectors/github';
import { verifyOneBot } from '../connectors/onebot';
import { verifyNotionToken } from '../connectors/notion';
import { verifyGiteaToken } from '../connectors/gitea';
import { validateConfiguredBase } from '../policy/ssrf';
import type { SecretStore } from '../model/secrets';
import type { HttpTransport } from '../net/transport';
import { planTick } from '../engine/scheduler';
import { applyRunResult, computeNextRun, flowMetrics, permissionSnapshotDrift, shouldFire, validateFlowStep, type FireReason } from '../engine/flows';
import { SUGGESTION_DEFAULT_CRON, suggestAutomations, type FlowSuggestion } from '../engine/flow-suggestions';
import { fingerprint } from '../lib/hash';
import { translate } from '../i18n';
import { routeMessage, normaliseText, HELP_ENTRIES, type ChatIntent, type CommandId, type RouteRef } from '../chat/router';
import { seedLabel, agentRoleLabel } from '../i18n/seed';
import { localizeSkillById } from '../i18n/skill-names';
export { classifyChatIntent } from '../chat/router';
import {
  createSeed,
  DEFAULT_SETTINGS,
  SEED_AGENTS,
  SEED_BACKUPS,
  SEED_CREDENTIALS,
  SEED_FLOWS,
  SEED_MEMORIES,
  SEED_MESSAGES,
  SEED_MODELS,
  SEED_NETWORK_EXITS,
  SEED_RULES,
  SEED_SKILLS,
} from './seed';

export const STORAGE_KEY = 'omni.workspace.v1';
export const SCHEMA_VERSION = 3;

const HOUR = 60 * 60 * 1000;

export type JobKind = 'plan' | 'step' | 'rollback' | 'compensate';

/**
 * Optional durable audit sink (the Electron shell supplies an append-only JSONL
 * journal). The store calls `append` fire-and-forget for every new hashed event;
 * a missing/failed port must never break a user action — localStorage remains the
 * default and the boot-time `adoptAuditJournal` reconciles the two.
 */
export interface AuditJournalPort {
  /** Append one new hashed event. May return a promise; rejections are ignored here. */
  append(event: AuditEvent): void | Promise<void>;
}

export interface Job {
  id: string;
  kind: JobKind;
  taskId: string;
  stepIndex?: number;
  dueAt: number;
}

export interface PendingRequest {
  taskId: string;
  planId: string;
  sessionId: string;
  prompt: string;
  agentId: string;
  /** Explicit planner intent (automation flows dispatch with a known workflow). */
  intentId?: string;
  /** Set when an automation flow dispatched this request. */
  flowId?: string;
  /** Metadata for a local image/file the user attached for a connector send. */
  localAttachment?: LocalAttachmentMeta;
}

export interface UiState {
  route: string;
  params: Record<string, string>;
  sidebarCollapsed: boolean;
  searchQuery: string;
  selectedSessionId: string | null;
  selectedTaskId: string | null;
  selectedApprovalId: string | null;
  selectedAgentId: string | null;
  settingsSection: string;
  quitPromptOpen: boolean;
  /** In-conversation drawer: 'settings:<section>' | 'task:<id>' | 'tasks' | 'approvals' | 'credentials'. Transient. */
  chatPanel: string | null;
  /** Per-session executor: an agent id, or absent meaning "automatic". */
  agentBySession: Record<string, string>;
  trayOpen: boolean;
  inspectorOpen: boolean;
  notificationsOpen: boolean;
  commandOpen: boolean;
  historySearch: string;
  /** Onboarding is open for this session. Separate from `settings.onboarded`, which is
   *  written the moment the flow mounts so a hard kill can never trap the user in it. */
  onboardingOpen: boolean;
}

export interface AppState {
  schemaVersion: number;
  bootedAt: number;
  user: User;
  settings: AppSettings;
  sessions: Session[];
  messages: Message[];
  plans: Record<string, Plan>;
  tasks: Task[];
  agents: Agent[];
  approvals: Approval[];
  snapshots: ApprovalSnapshot[];
  approvalRules: ApprovalRule[];
  skills: Skill[];
  credentials: Credential[];
  memories: Memory[];
  audit: AuditEvent[];
  notifications: Notification[];
  flows: Flow[];
  models: Model[];
  networkExits: NetworkExit[];
  backups: Backup[];
  shortcuts: Shortcut[];
  diagnostics: DiagnosticPackage[];
  window: { state: WindowState; ctx: WindowCtx };
  eStop: boolean;
  ui: UiState;
  runtime: {
    jobs: Job[];
    quit: boolean;
    lastTick: number;
    bootNote: 'none' | 'restored' | 'emergency' | 'recovered' | 'repaired';
    /** Set when the last persist write failed (storage full / unavailable). */
    storageWarning?: boolean;
    pending?: PendingRequest[];
  };
  auditVerdict: ChainVerdict;
}

export const SEED_USER: User = {
  id: 'user-1',
  displayName: 'Alex Rivera',
  avatar: 'AR',
  title: 'Head of Platform',
  email: 'alex@acme.com',
};

let counter = 0;
export const makeId = (prefix: string): string => {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36)}`;
};

const DAY = 24 * HOUR;

export function createInitialState(now = Date.now()): AppState {
  const seed = createSeed(now);
  const messages = SEED_MESSAGES(now);
  // The snapshot must fingerprint exactly the step payload, otherwise the TOCTOU
  // check rejects it on the very first approval (found by tests/store.test.ts).
  const approvalStep = seed.tasks.find((task) => task.id === 'task-0002')?.steps.find((step) => step.id === 'step-8');
  const snapshots: ApprovalSnapshot[] = [
    {
      id: 'snap-0001',
      taskId: 'task-0002',
      stepId: 'step-8',
      dryRunParams: approvalStep?.input ?? { count: 6, recipients: 6 },
      hash: fingerprint(approvalStep?.input ?? { count: 6, recipients: 6 }),
      version: 1,
      createdAt: now - 3 * HOUR + 18000,
      expired: false,
    },
  ];

  const state: AppState = {
    schemaVersion: SCHEMA_VERSION,
    bootedAt: now,
    user: SEED_USER,
    settings: { ...DEFAULT_SETTINGS },
    sessions: seed.sessions,
    messages,
    plans: {
      'plan-seed-1': seedPlan(now, 'reviewPr', 'agent-ada', 'plan-seed-1'),
      'plan-seed-2': seedPlan(now, 'triageInbox', 'agent-maya', 'plan-seed-2'),
    },
    tasks: seed.tasks,
    agents: SEED_AGENTS.map((agent) => ({ ...agent })),
    approvals: seed.approvals,
    snapshots,
    approvalRules: SEED_RULES.map((rule) => ({ ...rule })),
    skills: SEED_SKILLS.map((skill) => ({ ...skill })),
    credentials: SEED_CREDENTIALS.map((credential) => ({ ...credential })),
    memories: SEED_MEMORIES.map((memory) => ({ ...memory })),
    audit: seed.audit,
    notifications: seed.notifications,
    flows: SEED_FLOWS.map((flow) => ({ ...flow, nextRun: computeNextRun(flow, now) })),
    models: SEED_MODELS.map((model) => ({ ...model })),
    networkExits: SEED_NETWORK_EXITS.map((exit) => ({ ...exit })),
    backups: SEED_BACKUPS.map((backup) => ({ ...backup })),
    shortcuts: [],
    diagnostics: [],
    window: { state: 'startupRestore', ctx: defaultWindowCtx() },
    eStop: false,
    ui: {
      route: 'chat',
      params: {},
      sidebarCollapsed: false,
      searchQuery: '',
      // First screen is the empty greeting (§6.1); seeded conversations stay in history.
      selectedSessionId: null,
      selectedTaskId: null,
      selectedApprovalId: null,
      selectedAgentId: null,
      settingsSection: 'profile',
      quitPromptOpen: false,
      chatPanel: null,
      agentBySession: {},
      trayOpen: false,
      inspectorOpen: false,
      notificationsOpen: false,
      commandOpen: false,
      historySearch: '',
      onboardingOpen: !DEFAULT_SETTINGS.onboarded,
    },
    runtime: { jobs: [], quit: false, lastTick: now, bootNote: 'none', storageWarning: false },
    auditVerdict: verifyAuditChain(seed.audit),
  };
  return state;
}

/**
 * The seeded plans are reconstructed (not stored) so a plan's step decisions can
 * always be re-derived from the current policy instead of a stale copy.
 */
function seedPlan(now: number, intentId: string, agentId: string, id: string): Plan {
  const prompts: Record<string, string> = {
    reviewPr: 'Review the billing PRs',
    triageInbox: 'Clean up my inbox, archive the noise and draft replies',
  };
  const plan = makePlan(prompts[intentId] ?? 'Task', {
    agentId,
    provider: deterministicProvider,
    policy: {
      eStop: false,
      agent: SEED_AGENTS.find((agent) => agent.id === agentId),
      rules: SEED_RULES,
      egressEnabled: DEFAULT_SETTINGS.egress,
      connectedServices: ['github', 'gmail', 'notion'],
      allowedRoots: DEFAULT_SETTINGS.allowedRoots,
      now,
    },
    now,
    idFactory: () => `${id}-step-${Math.random().toString(36).slice(2, 6)}`,
  });
  return { ...plan, id };
}

export type Listener = () => void;


/* ---------------------------------------------------------------------------
 * Every message is routed before anything happens to it. The tables live in
 * `../chat/router`; the store only turns a route into a reply or a plan.
 * ------------------------------------------------------------------------- */

/**
 * Routes that are safe to restore on the next launch. Detail routes fall back to their
 * list so a stale id (a deleted task, a removed employee) can never boot into an empty
 * screen; anything unknown falls back to the chat.
 */
const RESTORABLE_ROUTES = new Set([
  'chat', 'history', 'search', 'tasks', 'approvals', 'agents', 'flows', 'observability',
  'memory', 'skills', 'credentials', 'settings', 'help', 'backups', 'developer', 'org',
]);
const DETAIL_ROUTE_PARENT: Record<string, string> = { task: 'tasks', workbench: 'agents' };

export class OmniStore {
  state: AppState;
  private listeners = new Set<Listener>();
  private version = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set when the persisted workspace was unreadable (recovered) or had to be repaired. */
  private bootRecovery: RecoveryMode = 'none';
  private lastPersistAt = 0;
  private static readonly PERSIST_INTERVAL_MS = 5000;
  private storage: Storage | null;

  private modelPort: ModelPort;
  private connectors: ConnectorRegistry;
  private transport: HttpTransport | null;
  private readSecret: ((ref: string) => Promise<string | null>) | null;
  /** Where a real connector token is sealed (keychain on desktop, memory in preview). */
  private secretStore: SecretStore | null;
  private readonly windowRole: 'main' | 'mini';
  private readonly auditJournal?: AuditJournalPort;
  /** In-memory bytes for composer attachments used by connector steps; never persisted. */
  private readonly localAttachments = new LocalAttachmentRegistry();
  private readonly shellCommands: {
    minimize: () => boolean;
    openApp?: (app: 'wechat' | 'qq') => Promise<boolean>;
    writeClipboard?: (text: string) => Promise<boolean>;
  };

  constructor(
    options: {
      persist?: boolean;
      storage?: Storage | null;
      now?: number;
      /** Injected by the shell; tests pass a fake, the shipped build an offline port. */
      modelPort?: ModelPort;
      /** Real connector adapters. Absent/empty ⇒ every step is simulated. */
      connectors?: ConnectorRegistry;
      transport?: HttpTransport;
      /** Resolves a vault reference to a plaintext token for one call. */
      readSecret?: (ref: string) => Promise<string | null>;
      /** Vault the connect wizard seals a real connector token into (never plaintext in state). */
      secretStore?: SecretStore;
      /**
       * Which desktop window this store serves. Capsule and mini windows share the
       * origin and localStorage profile with the main window, so their persisted
       * window state is meaningless: they adopt their own form and leave the shell's
       * bookkeeping untouched.
       */
      windowRole?: 'main' | 'mini';
      /** Durable audit journal (Electron shell). Absent in the browser preview/tests. */
      auditJournal?: AuditJournalPort;
      /** Shell hooks the store may call; injected so `src/core` stays platform-free. */
      shellCommands?: {
        minimize: () => boolean;
        openApp?: (app: 'wechat' | 'qq') => Promise<boolean>;
        writeClipboard?: (text: string) => Promise<boolean>;
      };
    } = {},
  ) {
    this.storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    this.modelPort = options.modelPort ?? offlineModelPort;
    this.connectors = options.connectors ?? new ConnectorRegistry();
    this.transport = options.transport ?? null;
    this.secretStore = options.secretStore ?? null;
    this.readSecret = options.readSecret ?? (options.secretStore ? (ref) => options.secretStore!.get(ref) : null);
    this.windowRole = options.windowRole ?? 'main';
    this.shellCommands = options.shellCommands ?? { minimize: () => false };
    this.auditJournal = options.auditJournal;
    const restored = options.persist === false ? null : this.load();
    this.state = restored ?? createInitialState(options.now ?? Date.now());
    this.applyStartupRoute(Boolean(restored));
    this.applyStartupRestore(Boolean(restored));
    if (this.bootRecovery !== 'none') this.state.runtime.bootNote = this.bootRecovery;
    if (this.windowRole !== 'main') {
      // A dedicated window *is* its form, whatever the shared profile says.
      this.state.window.state = 'miniShown';
    }
    this.bump();
  }

  /* ------------------------------------------------------------- plumbing */

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  private touch(): void {
    this.schedulePersist();
    this.bump();
  }

  /**
   * Re-render without scheduling a write. The engine tick mutates on every
   * second while work runs; serialising the whole workspace each time would be
   * wasteful, so timed updates coalesce into one write per PERSIST_INTERVAL_MS.
   */
  private bumpOnly(): void {
    this.bump();
  }

  private schedulePersist(): void {
    if (!this.storage) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => this.flush(), 350);
  }

  flush(): void {
    if (!this.storage) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.lastPersistAt = Date.now();
    try {
      const { runtime, ui, ...rest } = this.state;
      // Overlays are per-session state: a reload must not restore an open palette.
      const transientFree = {
        ...ui,
        commandOpen: false,
        notificationsOpen: false,
        trayOpen: false,
        quitPromptOpen: false,
        chatPanel: null,
      };
      let payload: Record<string, unknown> = {
        ...rest,
        ui: transientFree,
        runtime: { ...runtime, quit: false, jobs: runtime.jobs },
      };
      if (this.windowRole !== 'main') {
        // Preserve the main window's window/windowState record: a capsule or mini
        // window must never decide what the next cold start restores (§2.5.1 B).
        try {
          const previous = this.storage.getItem(STORAGE_KEY);
          const parsed = previous
            ? (JSON.parse(previous) as { window?: unknown; ui?: { route?: unknown; params?: unknown } })
            : null;
          if (parsed?.window) payload = { ...payload, window: parsed.window };
          // The mini window has its own store; it must not decide which page the MAIN
          // window reopens on (it would otherwise always reset the saved route to chat).
          if (parsed?.ui && typeof parsed.ui.route === 'string') {
            payload = {
              ...payload,
              ui: { ...(transientFree as unknown as Record<string, unknown>), route: parsed.ui.route, params: parsed.ui.params ?? {} },
            };
          }
        } catch {
          /* a corrupt record is better left alone than half-rewritten */
        }
      }
      this.storage.setItem(STORAGE_KEY, JSON.stringify(payload));
      if (this.state.runtime.storageWarning) {
        this.state.runtime.storageWarning = false;
        this.bumpOnly();
      }
    } catch {
      /* storage full / private mode: the session keeps working in memory — and says so
         in the shell banner instead of failing silently. */
      if (!this.state.runtime.storageWarning) {
        this.state.runtime.storageWarning = true;
        this.bumpOnly();
      }
    }
  }

  private load(): AppState | null {
    if (!this.storage) return null;
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.preserveUnreadable(raw);
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.preserveUnreadable(raw);
      return null;
    }
    const record = parsed as Partial<AppState>;
    const base = createInitialState(Date.now());
    let candidate: AppState;
    if (record.schemaVersion !== SCHEMA_VERSION) {
      const migrated = this.migrate(record);
      if (!migrated) {
        this.preserveUnreadable(raw);
        return null;
      }
      candidate = migrated;
    } else {
      candidate = record as AppState;
    }
    // Readable collections survive; missing or malformed ones fall back to defaults
    // instead of crashing the app later on a missing array.
    const { state, repaired } = sanitizeHydratedState(candidate, base);
    state.schemaVersion = SCHEMA_VERSION;
    state.auditVerdict = safeAuditVerdict(state.audit);
    state.runtime = { ...state.runtime, quit: false, bootNote: 'restored', storageWarning: false };
    if (repaired) this.bootRecovery = 'repaired';
    return state;
  }

  /** Keep the unreadable copy (bounded) so it can be inspected, and start fresh. */
  private preserveUnreadable(raw: string): void {
    this.bootRecovery = 'recovered';
    try {
      this.storage?.setItem(`${STORAGE_KEY}.corrupt`, raw.slice(0, 200_000));
    } catch {
      /* storage full / unavailable: the banner alone reports the recovery */
    }
  }

  /** Forward-only migrations; a schema bump keeps the workspace instead of wiping it. */
  private migrate(previous: Partial<AppState>): AppState | null {
    const next = createInitialState();
    if (!previous || typeof previous !== 'object') return next;
    return {
      ...next,
      ...previous,
      schemaVersion: SCHEMA_VERSION,
      settings: { ...next.settings, ...(previous.settings ?? {}) },
      ui: { ...next.ui, ...(previous.ui ?? {}) },
      runtime: { ...next.runtime, bootNote: 'restored' },
    } as AppState;
  }

  /**
   * Where the app opens.
   *
   * `settings.startupPage` used to be a setting that nothing read: the select wrote it and
   * the app always booted into the hard-coded `ui.route = 'chat'`. Now `rememberLastRoute`
   * (default on) reopens the page the user left on, turning it off pins `startupPage`, and
   * a mini window never restores into a page it cannot show.
   */
  private applyStartupRoute(restored: boolean): void {
    if (this.windowRole !== 'main') {
      this.state.ui.route = 'chat';
      this.state.ui.params = {};
      return;
    }
    // Undefined on profiles saved before this setting existed: treat as the default (on).
    const remember = this.state.settings.rememberLastRoute !== false;
    if (!remember) {
      const startup = this.state.settings.startupPage;
      this.state.ui.route = typeof startup === 'string' && RESTORABLE_ROUTES.has(startup) ? startup : 'chat';
      this.state.ui.params = {};
      return;
    }
    if (!restored) {
      this.state.ui.route = 'chat';
      return;
    }
    const current = this.state.ui.route;
    const parent = DETAIL_ROUTE_PARENT[current];
    if (parent) {
      this.state.ui.route = parent;
      this.state.ui.params = {};
    } else if (!RESTORABLE_ROUTES.has(current)) {
      this.state.ui.route = 'chat';
      this.state.ui.params = {};
    }
  }

  /**
   * §2.5.1 B: `紧急恢复 > 启动时总是显示主窗口 > 上次状态 > 默认`.
   * "上次退出无可达入口" is the emergency case (§2.6).
   */
  private applyStartupRestore(restored: boolean): void {
    const ctx = this.state.window.ctx;
    const last = this.state.window.state;
    const unreachable = restored && !hasReachableEntry(last, ctx);
    const next = {
      ...ctx,
      hasPersistedState: restored,
      emergency: unreachable,
      alwaysShowMain: this.state.settings.alwaysShowMainOnStart,
    };
    this.state.window.ctx = next;
    // A profile written before RFC-004 may name a capsule state; treat it as "hidden
    // to the tray" so the upgrade keeps the app in the background rather than opening
    // a window the user did not ask for.
    const normalisedLast =
      next.lastSessionState === 'capsuleShown' || next.lastSessionState === 'capsuleManuallyHidden'
        ? 'mainHidden'
        : next.lastSessionState;
    const result = windowMachine.send('startupRestore', 'restore', { ...next, lastSessionState: normalisedLast });
    this.state.window.state = (result.ok ? result.to : 'mainShown') as WindowState;
    this.state.runtime.bootNote = !restored ? 'none' : unreachable ? 'emergency' : 'restored';
  }

  /* -------------------------------------------------------------- helpers */

  /** Which planner the next task will use — shown in Settings and the chat footer. */
  modelLabel(): string {
    return this.modelPort.label();
  }

  modelAvailable(): boolean {
    return this.modelPort.available();
  }

  get runningTasks(): Task[] {
    return this.state.tasks.filter((task) => activeTaskStatuses.includes(task.status));
  }

  t(key: string, params?: Record<string, string | number>): string {
    return translate(this.state.settings.locale, key, params);
  }

  agent(agentId: string): Agent | undefined {
    return this.state.agents.find((agent) => agent.id === agentId);
  }

  /* ------------------------------------------------------- executor choice */

  private defaultAgentId(): string {
    const ada = this.state.agents.find((entry) => entry.id === 'agent-ada' && entry.status !== 'disabled' && entry.status !== 'offline');
    return ada?.id ?? this.state.agents[0]?.id ?? 'agent-ada';
  }

  /** Permissions an intent's steps require, as `service.action`. Empty for no known intent. */
  private requiredPermissions(text: string): string[] {
    const intent = detectIntent(text).intent;
    const permissions = new Set<string>();
    for (const step of intent.steps) {
      // Local cognition (plan/answer/local.*) is implicitly allowed by the policy kernel;
      // it is not a connector permission an employee has to hold.
      if (step.service === 'local') continue;
      permissions.add(`${step.service}.${step.action}`);
    }
    return [...permissions];
  }

  private agentCovers(agent: Agent, required: string[]): boolean {
    if (agent.status === 'disabled' || agent.status === 'offline') return false;
    return required.every((permission) => agent.permissions.includes(permission));
  }

  /** The employee configured for this session: an agent id, or 'auto'. */
  sessionAgent(sessionId: string | null | undefined = this.state.ui.selectedSessionId): string {
    if (!sessionId) return 'auto';
    return this.state.ui.agentBySession[sessionId] ?? 'auto';
  }

  /** Pin an executor for the current session ('auto' clears it). */
  setSessionAgent(agentId: string): void {
    const sessionId = this.state.ui.selectedSessionId ?? this.newSession();
    const next = { ...this.state.ui.agentBySession };
    if (agentId === 'auto' || !agentId) delete next[sessionId];
    else next[sessionId] = agentId;
    this.state.ui = { ...this.state.ui, agentBySession: next };
    this.touch();
  }

  /** Pick the employee whose granted permissions cover the request; fall back to Ada. */
  autoAgentFor(text: string): string {
    const required = this.requiredPermissions(text);
    if (required.length === 0) return this.defaultAgentId();
    const rank: Record<string, number> = { working: 0, onDuty: 1, standby: 2, idle: 3, paused: 4, error: 6 };
    const candidates = this.state.agents
      .filter((agent) => this.agentCovers(agent, required))
      .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
    return candidates[0]?.id ?? this.defaultAgentId();
  }

  /** The executor for a message: the session's pin wins; otherwise automatic. */
  resolveAgentFor(text: string, sessionId?: string | null): string {
    const assigned = this.sessionAgent(sessionId);
    if (assigned !== 'auto') {
      const agent = this.agent(assigned);
      if (agent && agent.status !== 'disabled' && agent.status !== 'offline') return agent.id;
    }
    return this.autoAgentFor(text);
  }

  /**
   * Would this employee have the permissions the request needs? Used before sending so a
   * missing grant can be answered with a one-click switch instead of a later policy card.
   */
  agentAccessFor(text: string, agentId: string): { ok: boolean; missing: string[]; alternative?: { id: string; name: string } } {
    const required = this.requiredPermissions(text);
    const agent = this.agent(agentId);
    if (!agent || required.length === 0) return { ok: true, missing: [] };
    const missing = required.filter((permission) => !agent.permissions.includes(permission));
    if (missing.length === 0) return { ok: true, missing: [] };
    const alternative = this.state.agents.find((candidate) => candidate.id !== agent.id && this.agentCovers(candidate, required));
    return { ok: false, missing, ...(alternative ? { alternative: { id: alternative.id, name: alternative.name } } : {}) };
  }

  task(taskId: string): Task | undefined {
    return this.state.tasks.find((task) => task.id === taskId);
  }

  approval(id: string): Approval | undefined {
    return this.state.approvals.find((approval) => approval.id === id);
  }

  policyFor(agentId: string): PolicyContext {
    const agent = this.agent(agentId);
    return {
      eStop: this.state.eStop,
      agent: agent ? { id: agent.id, permissions: agent.permissions } : undefined,
      rules: this.state.approvalRules,
      egressEnabled: this.state.settings.egress,
      // `local` and `filesystem` are device capabilities, not remote connectors,
      // so they are always "connected"; egress rules still apply to anything that
      // leaves the machine.
      connectedServices: [
        ...new Set<ConnectorService>([
          ...this.state.credentials
            .filter((credential) => credential.status === 'active' || credential.status === 'expiring')
            .map((credential) => credential.service),
          'local',
          'filesystem',
        ]),
      ],
      allowedRoots: this.state.settings.allowedRoots,
      now: Date.now(),
    };
  }

  record(input: Parameters<typeof appendAuditEvent>[1]): AuditEvent {
    const event = appendAuditEvent(this.state.audit, input);
    this.state.audit = [...this.state.audit, event];
    this.state.auditVerdict = verifyAuditChain(this.state.audit);
    if (this.auditJournal) {
      try {
        const pending = this.auditJournal.append(event);
        if (pending && typeof (pending as Promise<void>).catch === 'function') {
          void (pending as Promise<void>).catch(() => undefined);
        }
      } catch {
        // A failed journal append must not roll back the user's action.
      }
    }
    return event;
  }

  /**
   * Reconcile the in-memory/localStorage audit with a durable journal loaded at boot.
   *
   * Only a strictly valid journal is considered. It is adopted when local history is
   * empty, identical, or a prefix of the journal (a crash before localStorage caught
   * up, or a cleared profile). A local trail that is ahead, or a divergent history,
   * keeps the local chain and reports the reason — we never splice two chains.
   */
  adoptAuditJournal(events: AuditEvent[]): { adopted: boolean; reason: 'empty' | 'invalid' | 'same' | 'local-ahead' | 'conflict' | 'adopted' } {
    if (!Array.isArray(events) || events.length === 0) return { adopted: false, reason: 'empty' };
    if (!verifyAuditChain(events).ok) return { adopted: false, reason: 'invalid' };
    const local = this.state.audit;
    const isPrefix = local.every((event, index) => events[index]?.hash === event.hash && events[index]?.seq === event.seq);
    if (isPrefix && events.length === local.length) return { adopted: false, reason: 'same' };
    if (isPrefix) {
      this.state.audit = [...events];
      this.state.auditVerdict = verifyAuditChain(this.state.audit);
      this.touch();
      return { adopted: true, reason: 'adopted' };
    }
    const journalIsPrefix = events.every((event, index) => local[index]?.hash === event.hash && local[index]?.seq === event.seq);
    if (journalIsPrefix) return { adopted: false, reason: 'local-ahead' };
    return { adopted: false, reason: 'conflict' };
  }

  notify(input: Omit<Notification, 'id' | 'createdAt' | 'read'> & { read?: boolean }): void {
    const notification: Notification = {
      ...input,
      read: input.read ?? false,
      id: makeId('ntf'),
      createdAt: Date.now(),
    };
    this.state.notifications = [notification, ...this.state.notifications].slice(0, 200);
  }

  private windowCtx(overrides: Partial<WindowCtx> = {}): WindowCtx {
    return {
      ...this.state.window.ctx,
      runningTasks: this.runningTasks.length,
      ...overrides,
    };
  }

  private sendWindow(event: string, overrides: Partial<WindowCtx> = {}): SendResult<WindowCtx> {
    const ctx = this.windowCtx(overrides);
    const result = windowMachine.send(this.state.window.state, event, ctx);
    if (result.ok) {
      this.state.window.state = result.to as WindowState;
      this.state.window.ctx = { ...ctx, miniHasFocus: result.to === 'miniFocused' };
      const visibility = deriveVisibility(result.to as WindowState);
      this.state.ui.quitPromptOpen = result.to === 'quitConfirm' && this.runningTasks.length > 0;
      if (!visibility.main && !this.state.window.ctx.trayAvailable) {
        // Guard rail for the guard rail: never leave the user stranded (§2.6).
        this.state.window.state = 'mainShown' as WindowState;
      }
      this.persistSessionState();
      this.touch();
    }
    return result;
  }

  private persistSessionState(): void {
    this.state.window.ctx.lastSessionState = toSessionState(this.state.window.state);
  }

  /* ----------------------------------------------------------- window API */

  /**
   * Minimising is a *native* window operation (RFC-004): the taskbar owns it, so the
   * renderer tracks no state and cannot get it wrong. The shell does the actual
   * `win.minimize()`; the preview shell has no taskbar and says so.
   */
  minimizeMain(): void {
    // The shell performs the native minimise. When no desktop shell is attached (the
    // browser preview) there is no taskbar to minimise into, and saying nothing would
    // look like a dead button.
    if (!this.shellCommands.minimize()) {
      this.notify({ type: 'info', titleKey: 'window.minimizePreviewOnly', bodyKey: 'window.minimizePreviewOnlyBody' });
    }
  }

  /**
   * The shell surfaced the main window (tray, mini expand, or a deep link). The
   * renderer's window state may still describe the previous form, so it is reconciled
   * here — otherwise the main window is visible but paints the backdrop.
   */
  syncFromShell(): void {
    const state = this.state.window.state;
    if (state === 'miniShown' || state === 'miniFocused' || state === 'miniHiddenKept') {
      this.sendWindow('expandMini');
      return;
    }
    if (state === 'mainHidden') this.sendWindow('openMain');
  }

  closeMain(): void {
    this.sendWindow('closeMain');
  }

  openMain(): void {
    this.sendWindow('openMain');
  }

  globalKey(): void {
    const state = this.state.window.state;
    if (state === 'miniFocused' && !this.state.settings.hotkeyHideWhenFocused) return;
    this.sendWindow('globalKey');
  }

  dismissMini(): void {
    this.sendWindow('dismissMini');
  }

  closeMini(): void {
    const result = this.sendWindow('closeMini');
    if (result.ok) {
      const session = this.state.sessions.find((entry) => entry.id === this.state.ui.selectedSessionId);
      if (session) {
        this.state.sessions = this.state.sessions.map((entry) =>
          entry.id === session.id ? { ...entry, updatedAt: Date.now() } : entry,
        );
      }
      // §2.2 rule 5: closing mini is *not* terminal; the app keeps running (in the tray).
      this.sendWindow('sessionArchived');
    }
  }

  expandMini(): void {
    this.sendWindow('expandMini');
    this.state.ui.route = 'chat';
  }

  requestQuit(): void {
    this.sendWindow('quitRequest');
    this.state.ui.quitPromptOpen = true;
    this.touch();
  }

  confirmQuit(): void {
    const ctx = this.windowCtx({ quitAcknowledged: true });
    const result = windowMachine.send(this.state.window.state, 'confirmQuit', ctx);
    if (result.ok) {
      this.state.window.state = result.to as WindowState;
      this.state.runtime.quit = true;
      this.state.ui.quitPromptOpen = false;
      this.state.runtime.jobs = [];
      this.touch();
    }
  }

  cancelQuit(): void {
    this.sendWindow('cancelQuit');
    this.state.ui.quitPromptOpen = false;
    this.touch();
  }

  setTrayAvailable(available: boolean): void {
    this.state.window.ctx.trayAvailable = available;
    if (!available && this.state.window.state === 'mainHidden') {
      // §2.6: no tray means hiding the window would strand the process.
      this.state.window.state = 'mainShown' as WindowState;
    }
    this.touch();
  }

  /* -------------------------------------------------------------- routing */

  navigate(route: string, params: Record<string, string> = {}): void {
    this.state.ui.route = route;
    this.state.ui.params = params;
    this.state.ui.notificationsOpen = false;
    this.state.ui.commandOpen = false;
    if (route === 'task' && params.id) this.state.ui.selectedTaskId = params.id;
    if (route === 'workbench' && params.id) this.state.ui.selectedAgentId = params.id;
    if (route === 'approvals' && params.id) this.state.ui.selectedApprovalId = params.id;
    this.touch();
  }

  setUi(patch: Partial<UiState>): void {
    this.state.ui = { ...this.state.ui, ...patch };
    this.touch();
  }

  /* -------------------------------------------------------------- settings */

  setSettings(patch: Partial<AppSettings>): void {
    this.state.settings = { ...this.state.settings, ...patch };
    if (patch.approvalTimeoutMs) {
      this.state.approvals = this.state.approvals.map((approval) =>
        approval.status === 'pending' || approval.status === 'reviewing'
          ? { ...approval, deadlineAt: approval.createdAt + (patch.approvalTimeoutMs as number) }
          : approval,
      );
    }
    this.touch();
  }

  setLocale(locale: 'en' | 'zh'): void {
    this.setSettings({ locale });
  }

  setTheme(theme: 'light' | 'dark' | 'system'): void {
    this.setSettings({ theme });
  }

  setAccent(accent: string): boolean {
    this.setSettings({ accent });
    return true;
  }

  /* ---------------------------------------------------------------- chat */

  newSession(source: 'main' | 'mini' = 'main'): string {
    const session = {
      id: makeId('session'),
      title: this.t('chat.newChat'),
      source,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      archived: false,
      draft: '',
    };
    this.state.sessions = [session, ...this.state.sessions];
    this.state.ui.selectedSessionId = session.id;
    this.state.ui.route = 'chat';
    this.touch();
    return session.id;
  }

  selectSession(id: string): void {
    this.state.ui.selectedSessionId = id;
    this.state.ui.route = 'chat';
    this.touch();
  }

  setDraft(sessionId: string, draft: string): void {
    this.state.sessions = this.state.sessions.map((session) =>
      session.id === sessionId ? { ...session, draft, updatedAt: Date.now() } : session,
    );
    this.touch();
  }

  renameSession(sessionId: string, title: string): void {
    this.state.sessions = this.state.sessions.map((session) =>
      session.id === sessionId ? { ...session, title: title.trim() || session.title } : session,
    );
    this.touch();
  }

  archiveSession(sessionId: string, archived: boolean): void {
    this.state.sessions = this.state.sessions.map((session) =>
      session.id === sessionId ? { ...session, archived } : session,
    );
    this.touch();
  }

  deleteSession(sessionId: string): void {
    this.state.sessions = this.state.sessions.filter((session) => session.id !== sessionId);
    this.state.messages = this.state.messages.filter((message) => message.sessionId !== sessionId);
    if (this.state.ui.selectedSessionId === sessionId) {
      this.state.ui.selectedSessionId = this.state.sessions[0]?.id ?? null;
    }
    this.touch();
  }

  /**
   * Ask. The plan is produced after a short "thinking" job so the UI can show a
   * real planning phase, and the plan is persisted so a reload does not lose it.
   */
  /**
   * Greetings and thanks are *messages*, not work orders.
   *
   * Sending "你好" used to classify as a generic task, materialise a two-step plan and
   * get step 1 blocked by the policy kernel — so the first thing a new user saw was a red
   * "this employee lacks permission" card in reply to hello. A conversational product
   * must answer a greeting conversationally; the safety layer is for actions, and a
   * greeting is not one.
   */
  /**
   * "What can you do?" is the most valuable question a new user asks, and it is not a
   * work order. Answering it used to mean materialising a generic two-step plan whose
   * first step the policy kernel blocked — a red card in reply to "what can you do".
   */
  /** Every question is answered here without creating a task. */

  /* ------------------------------------------------- on-device assistant */

  /** Service connections at a glance: real vs demo-only, and which core services lack a real one. */
  private serviceConnections(): { real: string[]; demo: string[]; missingCore: string[] } {
    const order = ['github', 'qq', 'notion', 'gmail', 'gitea'];
    const active = this.state.credentials.filter((credential) => credential.status === 'active' || credential.status === 'expiring');
    const unique = (values: string[]) => order.filter((service) => values.includes(service));
    const real = unique(active.filter((credential) => !credential.demo).map((credential) => credential.service));
    const demo = unique(active.filter((credential) => credential.demo).map((credential) => credential.service));
    const missingCore = ['github', 'qq', 'notion'].filter((service) => !real.includes(service));
    return { real, demo, missingCore };
  }

  private serviceName(service: string): string {
    const key = `service.${service}`;
    const label = this.t(key);
    return label === key ? service : label;
  }

  /** Prioritised, grounded "what should I do next" items, shared by the briefing and its own answer. */
  private nextStepParts(): { text: string; chips: ChatAction[]; approvalIds?: string[]; taskIds?: string[] }[] {
    const tr = (key: string, params?: Record<string, string | number>): string => this.t(key, params);
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const conn = this.serviceConnections();
    const parts: { text: string; chips: ChatAction[]; approvalIds?: string[]; taskIds?: string[] }[] = [];
    const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
    const pending = this.state.approvals
      .filter((approval) => approval.status === 'pending' || approval.status === 'reviewing')
      .sort((left, right) => (rank[left.riskLevel] ?? 3) - (rank[right.riskLevel] ?? 3) || left.createdAt - right.createdAt);
    if (pending.length > 0) {
      const top = pending[0]!;
      const task = this.task(top.taskId);
      parts.push({
        text: this.t('chat.next.approvals', {
          n: pending.length,
          risk: this.t(`risk.${top.riskLevel}`),
          title: task ? seedLabel(task.title, tr) : top.taskId,
        }),
        chips: [chip('approvals', 'panel', 'chat.action.openApprovals')],
        approvalIds: pending.slice(0, 2).map((approval) => approval.id),
      });
    }
    const awaitingInput = this.state.tasks.filter((task) => task.status === 'awaitingInput');
    if (awaitingInput.length > 0) {
      parts.push({
        text: this.t('chat.next.inputs', { n: awaitingInput.length }),
        chips: [chip('tasks', 'panel', 'chat.action.openTasks')],
        taskIds: awaitingInput.slice(0, 2).map((task) => task.id),
      });
    }
    const awaitingConfirm = this.state.tasks.filter((task) => task.status === 'awaitingConfirm');
    if (awaitingConfirm.length > 0) {
      parts.push({
        text: this.t('chat.next.confirms', { n: awaitingConfirm.length }),
        chips: [chip('tasks', 'panel', 'chat.action.openTasks')],
        taskIds: awaitingConfirm.slice(0, 2).map((task) => task.id),
      });
    }
    const failed = this.state.tasks.filter((task) => task.status === 'failed');
    if (failed.length > 0) {
      parts.push({
        text: this.t('chat.next.failed', { n: failed.length }),
        chips: [chip('tasks', 'panel', 'chat.action.openTasks')],
        taskIds: failed.slice(-2).map((task) => task.id),
      });
    }
    if (conn.missingCore.length > 0) {
      parts.push({
        text: this.t('chat.next.connections', { services: conn.missingCore.map((service) => this.serviceName(service)).join(', ') }),
        chips: [chip('credentials', 'panel', 'chat.action.openCredentials')],
      });
    }
    if (this.state.backups.length === 0) {
      parts.push({
        text: this.t('chat.next.backup'),
        chips: [chip('settings:backup', 'panel', 'chat.action.openBackupSettings')],
      });
    }
    return parts;
  }

  private nextStepAnswer() {
    const parts = this.nextStepParts();
    if (parts.length === 0) return { meta: 'notice' as const, content: this.t('chat.next.clear'), actions: [] as ChatAction[] };
    const lines = [this.t('chat.next.header'), ...parts.map((part) => this.t('chat.next.item', { text: part.text }))];
    const seen = new Set<string>();
    const actions: ChatAction[] = [];
    for (const part of parts) {
      for (const chip of part.chips) {
        const key = `${chip.kind}:${chip.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          actions.push(chip);
        }
      }
    }
    const approvalIds = parts.flatMap((part) => part.approvalIds ?? []).slice(0, 3);
    const taskIds = parts.flatMap((part) => part.taskIds ?? []).slice(0, 3);
    return {
      meta: 'notice' as const,
      content: lines.join('\n'),
      ...(actions.length > 0 ? { actions } : {}),
      ...(approvalIds.length > 0 ? { approvalIds } : {}),
      ...(taskIds.length > 0 ? { taskIds } : {}),
    };
  }

  private briefingAnswer() {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const data = buildDigest(this.state, (key, params) => this.t(key, params));
    const actions: ChatAction[] = [];
    if (data.flags.pendingApprovals > 0) actions.push(chip('approvals', 'panel', 'chat.action.openApprovals'));
    if (data.flags.hasActiveOrWaiting) actions.push(chip('tasks', 'panel', 'chat.action.openTasks'));
    if (data.flags.missingConnections) actions.push(chip('credentials', 'panel', 'chat.action.openCredentials'));
    if (data.flags.noBackup) actions.push(chip('settings:backup', 'panel', 'chat.action.openBackupSettings'));
    return {
      meta: 'digest' as const,
      content: data.plain,
      ...(actions.length > 0 ? { actions } : {}),
      ...(data.approvalIds.length > 0 ? { approvalIds: data.approvalIds } : {}),
      ...(data.taskIds.length > 0 ? { taskIds: data.taskIds } : {}),
    };
  }

  private explainAnswer() {
    const sessionId = this.state.ui.selectedSessionId;
    const tasks = this.state.tasks;
    const task =
      (sessionId ? [...tasks].reverse().find((entry) => entry.sessionId === sessionId) : undefined) ??
      [...tasks].reverse()[0];
    if (!task) {
      const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
      return { meta: 'notice' as const, content: this.t('chat.why.none'), actions: [chip('tasks', 'panel', 'chat.action.openTasks')] };
    }
    return this.explainTaskAnswer(task);
  }

  /** The task a pronoun follow-up (“它呢”) points at: the last task/approval a reply referenced. */
  private resolveFollowUpTask(): Task | undefined {
    const sessionId = this.state.ui.selectedSessionId;
    const assistants = this.state.messages
      .filter((message) => message.sessionId === sessionId && message.role === 'assistant')
      .reverse();
    for (const message of assistants) {
      for (const taskId of message.taskIds ?? []) {
        const task = this.task(taskId);
        if (task) return task;
      }
      for (const approvalId of message.approvalIds ?? []) {
        const approval = this.state.approvals.find((entry) => entry.id === approvalId);
        if (approval) {
          const task = this.task(approval.taskId);
          if (task) return task;
        }
      }
    }
    return [...this.state.tasks].reverse().find((task) => task.sessionId === sessionId);
  }

  private followUpAnswer() {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const task = this.resolveFollowUpTask();
    if (!task) {
      return {
        meta: 'notice' as const,
        content: this.t('chat.followup.none'),
        actions: [chip('tasks', 'panel', 'chat.action.openTasks')],
      };
    }
    return this.explainTaskAnswer(task);
  }

  private explainTaskAnswer(task: Task) {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const tr = (key: string, params?: Record<string, string | number>): string => this.t(key, params);
    const title = seedLabel(task.title, tr);
    const lines = [this.t('chat.why.intro', { title })];
    const tasksChip = chip('tasks', 'panel', 'chat.action.openTasks');
    let actions: ChatAction[] = [tasksChip];
    let approvalIds: string[] | undefined;
    const taskIds: string[] = [task.id];
    if (task.status === 'awaitingApproval' || task.status === 'inApproval') {
      const approval = this.state.approvals.find((entry) => entry.taskId === task.id && (entry.status === 'pending' || entry.status === 'reviewing'));
      const step =
        task.steps.find((entry) => entry.status === 'awaitingApproval') ??
        (approval ? task.steps.find((entry) => entry.id === approval.stepId) : undefined);
      if (approval && step) {
        lines.push(
          this.t('chat.why.awaitingApproval', {
            n: step.index + 1,
            step: this.t(step.titleKey),
            risk: this.t(`risk.${approval.riskLevel}`),
            reversibility: this.t(`reversibility.${approval.reversibility}`),
            service: this.serviceName(step.service),
          }),
        );
        approvalIds = [approval.id];
        actions = [chip('approvals', 'panel', 'chat.action.openApprovals'), tasksChip];
      } else {
        lines.push(this.t('chat.why.awaitingApprovalGeneric'));
        actions = [chip('approvals', 'panel', 'chat.action.openApprovals'), tasksChip];
      }
    } else if (task.status === 'awaitingInput') {
      const questions = (task.questions ?? []).map((question) => question.text).join(' / ') || '—';
      lines.push(this.t('chat.why.awaitingInput', { questions }));
    } else if (task.status === 'awaitingConfirm') {
      lines.push(this.t('chat.why.awaitingConfirm'));
    } else if (task.status === 'executing' || task.status === 'queued' || task.status === 'paused') {
      lines.push(this.t('chat.why.running'));
    } else if (task.status === 'failed') {
      const failedStep =
        task.steps.find((entry) => entry.errorCode) ?? task.steps.find((entry) => entry.status === 'failed') ?? task.steps[task.steps.length - 1];
      lines.push(
        this.t('chat.why.failed', {
          n: failedStep ? failedStep.index + 1 : 0,
          step: failedStep ? this.t(failedStep.titleKey) : '—',
          code: failedStep?.errorCode ? ` (${failedStep.errorCode})` : '',
        }),
      );
    } else if (task.status === 'cancelled') {
      const code = task.cancelReason ?? 'BLOCKED';
      const hintKey =
        code === 'CONN_NOT_CONNECTED'
          ? 'chat.why.hint.notConnected'
          : code === 'PERM_DENIED'
            ? 'chat.why.hint.permission'
            : code === 'ESTOP_ACTIVE'
              ? 'chat.why.hint.estop'
              : code === 'SEC_REDLINE_BLOCKED'
                ? 'chat.why.hint.redline'
                : 'chat.why.hint.generic';
      lines.push(this.t('chat.why.blocked', { code, hint: this.t(hintKey) }));
      const chips: ChatAction[] = [];
      if (code === 'CONN_NOT_CONNECTED') chips.push(chip('credentials', 'panel', 'chat.action.openCredentials'));
      if (code === 'PERM_DENIED') chips.push(chip('agents', 'route', 'chat.action.openAgents'));
      chips.push(tasksChip);
      actions = chips;
    } else if (task.status === 'succeeded') {
      lines.push(this.t('chat.why.succeeded'));
    } else {
      lines.push(this.t('chat.why.generic'));
    }
    return {
      meta: 'notice' as const,
      content: lines.join('\n'),
      actions,
      ...(approvalIds ? { approvalIds } : {}),
      taskIds,
    };
  }

  private findAnswer(query: string) {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const openSearch = chip('open-search', 'command', 'chat.action.openSearch');
    const q = query.trim();
    if (!q) return { meta: 'notice' as const, content: this.t('chat.find.ask'), actions: [openSearch] };
    const hits = this.search(q);
    if (hits.length === 0) {
      return { meta: 'notice' as const, content: this.t('chat.find.none', { q }), actions: [openSearch] };
    }
    const shown = hits.slice(0, 5);
    const lines = [this.t('chat.find.title', { n: hits.length, q })];
    for (const hit of shown) {
      const kindKey = `chat.local.kind.${hit.kind}`;
      const kindLabel = this.t(kindKey);
      lines.push(
        this.t('chat.find.line', {
          kind: kindLabel === kindKey ? hit.kind : kindLabel,
          title: hit.title,
          sub: hit.subtitle ? this.t('chat.find.sub', { subtitle: hit.subtitle }) : '',
        }),
      );
    }
    if (hits.length > shown.length) lines.push(this.t('chat.find.more', { n: hits.length - shown.length }));
    const taskIds = hits.filter((hit) => hit.kind === 'task').map((hit) => hit.id).slice(0, 2);
    return {
      meta: 'notice' as const,
      content: lines.join('\n'),
      actions: [openSearch],
      ...(taskIds.length > 0 ? { taskIds } : {}),
    };
  }


  private memoryLine(memory: Memory, max = 90): string {
    const raw = memory.content.length > max ? `${memory.content.slice(0, max)}…` : memory.content;
    return this.t('chat.memory.listLine', { content: raw, source: memory.source });
  }

  private rememberAnswer(content: string) {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const memoryChip = chip('memory', 'route', 'chat.action.openMemory');
    const text = content.trim();
    if (!text) return { meta: 'notice' as const, content: this.t('chat.memory.ask'), actions: [memoryChip] };
    if (text.length > 500) return { meta: 'notice' as const, content: this.t('chat.memory.tooLong'), actions: [memoryChip] };
    if (this.state.memories.some((memory) => memory.content.trim() === text)) {
      return { meta: 'notice' as const, content: this.t('chat.memory.duplicate'), actions: [memoryChip] };
    }
    const now = Date.now();
    const memory: Memory = {
      id: makeId('mem'),
      type: 'semantic',
      content: text,
      source: this.t('chat.memory.source'),
      trustLevel: 'trusted',
      freshness: 1,
      confidence: 1,
      citations: 0,
      privacyZone: 'work',
      tags: ['chat'],
      createdAt: now,
      updatedAt: now,
    };
    this.state.memories = [memory, ...this.state.memories];
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'memory.write',
      resource: memory.id,
      params: { source: 'chat', length: text.length },
      result: 'success',
    });
    this.touch();
    return { meta: 'notice' as const, content: this.t('chat.memory.saved', { content: text }), actions: [memoryChip] };
  }

  private recallAnswer(query: string) {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    const memoryChip = chip('memory', 'route', 'chat.action.openMemory');
    const q = query.trim();
    const all = this.state.memories;
    if (!q) {
      if (all.length === 0) {
        return { meta: 'notice' as const, content: this.t('chat.memory.noneQ'), actions: [memoryChip] };
      }
      const shown = all.slice(0, 3);
      const lines = [this.t('chat.memory.listTitle', { n: all.length }), ...shown.map((memory) => this.memoryLine(memory))];
      if (all.length > shown.length) lines.push(this.t('chat.memory.listMore', { n: all.length - shown.length }));
      return { meta: 'notice' as const, content: lines.join('\n'), actions: [memoryChip] };
    }
    const needle = q.toLowerCase();
    const matches = all.filter(
      (memory) => memory.content.toLowerCase().includes(needle) || memory.tags.some((tag) => tag.toLowerCase().includes(needle)),
    );
    if (matches.length === 0) {
      return { meta: 'notice' as const, content: this.t('chat.memory.none', { q }), actions: [memoryChip] };
    }
    const shown = matches.slice(0, 3);
    const lines = [this.t('chat.memory.title', { q, n: matches.length }), ...shown.map((memory) => this.memoryLine(memory))];
    if (matches.length > shown.length) lines.push(this.t('chat.memory.listMore', { n: matches.length - shown.length }));
    return { meta: 'notice' as const, content: lines.join('\n'), actions: [memoryChip] };
  }

  private answerForRoute(
    route: RouteRef,
    text: string,
    agentId: string,
  ): {
    meta: NonNullable<Message['meta']>;
    content: string;
    actions?: ChatAction[];
    approvalIds?: string[];
    taskIds?: string[];
  } {
    const chip = (id: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id, kind, labelKey });
    switch (route.kind) {
      case 'greeting':
        return {
          meta: 'greeting',
          content: this.t('chat.smallTalkReply', { agent: this.agent(agentId)?.name ?? agentId }),
        };
      case 'thanks':
        return { meta: 'greeting', content: this.t('chat.thanksReply') };
      case 'ack': {
        const pending = this.state.approvals.filter((a) => a.status === 'pending' || a.status === 'reviewing');
        if (pending.length > 0) {
          // "好的/可以" is never a decision on an approval. The user clicks the card.
          return {
            meta: 'notice',
            content: this.t('chat.ackPendingApproval'),
            approvalIds: pending.slice(0, 3).map((a) => a.id),
            actions: [chip('approvals', 'panel', 'chat.action.openApprovals')],
          };
        }
        return { meta: 'greeting', content: this.t('chat.ackReply') };
      }
      case 'identity':
        return { meta: 'identity', content: this.t('chat.identityReply') };
      case 'capabilities': {
        const conn = this.serviceConnections();
        const pendingCount = this.state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing').length;
        const lines = [
          this.t('chat.capabilitiesIntro'),
          this.t('chat.capabilities.live', {
            real: conn.real.length > 0 ? conn.real.map((service) => this.serviceName(service)).join(', ') : this.t('chat.local.none'),
            pending: pendingCount,
            running: this.runningTasks.length,
          }),
          this.t('chat.capabilities.try'),
        ];
        return { meta: 'capabilities', content: lines.join('\n\n') };
      }
      case 'time':
      case 'date': {
        const now = new Date();
        const locale = this.state.settings.locale === 'zh' ? 'zh-CN' : 'en-US';
        if (route.kind === 'time') {
          const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
          return { meta: 'time', content: this.t('chat.timeAnswer', { time }) };
        }
        const date = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(now);
        return { meta: 'date', content: this.t('chat.dateAnswer', { date }) };
      }
      case 'help':
        return this.helpAnswer(route.id);
      case 'status':
        return this.statusAnswer(route.id);
      case 'briefing':
        return this.briefingAnswer();
      case 'nextStep':
        return this.nextStepAnswer();
      case 'explain':
        return this.explainAnswer();
      case 'find':
        return this.findAnswer(route.query);
      case 'remember':
        return this.rememberAnswer(route.content);
      case 'recall':
        return this.recallAnswer(route.query);
      case 'followUp':
        return this.followUpAnswer();
      case 'saveShortcut':
        return this.saveShortcutAnswer(route.name, route.prompt);
      case 'question':
        return {
          meta: 'notice',
          content: this.t('chat.needModel'),
          actions: [chip('settings:models', 'panel', 'chat.action.openModelSettings')],
        };
      case 'ambiguous':
        return {
          meta: 'notice',
          content: this.t('chat.ambiguousAsk'),
          actions: [
            { id: 'answer', kind: 'send', labelKey: 'chat.action.answerInstead', text, force: 'answer' },
            { id: 'task', kind: 'send', labelKey: 'chat.action.delegate', text, force: 'task' },
          ],
        };
      case 'command':
        return this.commandAnswer(route.id);
      default:
        return { meta: 'notice', content: this.t('chat.ackReply') };
    }
  }

  private helpAnswer(id: string): {
    meta: NonNullable<Message['meta']>;
    content: string;
    actions?: ChatAction[];
    approvalIds?: string[];
    taskIds?: string[];
  } {
    if (id === 'briefing') {
      // The "new here" guide: rendered as a structured card (the body is just the lead).
      return {
        meta: 'briefing',
        content: this.t('chat.briefing.lead'),
        actions: [
          { id: 'settings:models', kind: 'panel', labelKey: 'chat.briefing.models' },
          { id: 'open-search', kind: 'command', labelKey: 'chat.briefing.search' },
        ],
      };
    }
    const entry = HELP_ENTRIES.find((item) => item.id === id);
    const bodyKey = `chat.help.${id}.body`;
    const actions: ChatAction[] = [];
    if (entry?.action) actions.push({ id: entry.action.id, kind: entry.action.kind, labelKey: entry.action.labelKey });
    for (const extra of entry?.extraActions ?? []) {
      actions.push({ id: extra.id, kind: extra.kind, labelKey: extra.labelKey });
    }
    // Topics that can be decided inside the conversation get explicit chips.
    if (id === 'switchMode') {
      actions.push(
        { id: 'mode:standard', kind: 'command', labelKey: 'chat.action.modeStandard' },
        { id: 'mode:pro', kind: 'command', labelKey: 'chat.action.modePro' },
      );
    }
    if (id === 'theme') {
      actions.push(
        { id: 'theme:light', kind: 'command', labelKey: 'chat.action.themeLight' },
        { id: 'theme:dark', kind: 'command', labelKey: 'chat.action.themeDark' },
        { id: 'theme:system', kind: 'command', labelKey: 'chat.action.themeSystem' },
      );
    }
    if (id === 'language') {
      actions.push(
        { id: 'locale:en', kind: 'command', labelKey: 'chat.action.langEnglish' },
        { id: 'locale:zh', kind: 'command', labelKey: 'chat.action.langChinese' },
      );
    }
    return { meta: 'help', content: this.t(bodyKey), actions: actions.length > 0 ? actions : undefined };
  }

  private statusAnswer(id: string): {
    meta: NonNullable<Message['meta']>;
    content: string;
    actions?: ChatAction[];
    approvalIds?: string[];
    taskIds?: string[];
  } {
    const chip = (cid: string, kind: ChatAction['kind'], labelKey: string): ChatAction => ({ id: cid, kind, labelKey });
    const active = this.runningTasks;
    const pendingApprovals = this.state.approvals.filter((a) => a.status === 'pending' || a.status === 'reviewing');
    switch (id) {
      case 'tasks': {
        const succeeded = this.state.tasks.filter((t) => t.status === 'succeeded').length;
        const failed = this.state.tasks.filter((t) => t.status === 'failed').length;
        return {
          meta: 'status',
          content: this.t('chat.status.tasks', { total: this.state.tasks.length, succeeded, failed, running: active.length }),
          actions: [chip('tasks', 'panel', 'chat.action.openTasks')],
        };
      }
      case 'runningTasks': {
        if (active.length === 0) {
          return { meta: 'status', content: this.t('chat.status.runningTasks.none'), taskIds: [] };
        }
        return {
          meta: 'status',
          content: this.t('chat.status.runningTasks', { n: active.length }),
          taskIds: active.slice(0, 6).map((t) => t.id),
        };
      }
      case 'approvals': {
        if (pendingApprovals.length === 0) {
          return {
            meta: 'status',
            content: this.t('chat.status.approvals.none'),
            actions: [chip('approvals', 'panel', 'chat.action.openApprovals')],
          };
        }
        return {
          meta: 'status',
          content: this.t('chat.status.approvals', { n: pendingApprovals.length }),
          approvalIds: pendingApprovals.slice(0, 5).map((a) => a.id),
          actions: [chip('approvals', 'panel', 'chat.action.openApprovals')],
        };
      }
      case 'employees': {
        const by = (status: string): number => this.state.agents.filter((a) => a.status === status).length;
        return {
          meta: 'status',
          content: this.t('chat.status.employees', {
            total: this.state.agents.length,
            working: by('working'),
            onDuty: by('onDuty'),
            standby: by('standby') + by('idle'),
            paused: by('paused'),
            offline: by('offline') + by('disabled'),
          }),
          actions: [chip('agents', 'route', 'chat.action.openAgents')],
        };
      }
      case 'connectors': {
        const usable = this.state.credentials.filter((c) => c.status === 'active' || c.status === 'expiring');
        const names = [...new Set(usable.map((c) => c.service))];
        const expiring = this.state.credentials.filter((c) => c.status === 'expiring').map((c) => c.service);
        return {
          meta: 'status',
          content: this.t('chat.status.connectors', {
            n: names.length,
            list: names.length > 0 ? names.join(', ') : '—',
            expiring: expiring.length > 0 ? [...new Set(expiring)].join(', ') : '—',
          }),
          actions: [chip('credentials', 'panel', 'chat.action.openCredentials')],
        };
      }
      case 'memory': {
        const top = this.state.memories.slice(0, 2);
        const lines = [
          this.t('chat.status.memory', { n: this.state.memories.length }),
          ...top.map((memory) => this.memoryLine(memory, 70)),
        ];
        return {
          meta: 'status',
          content: lines.join('\n'),
          actions: [chip('memory', 'route', 'chat.action.openMemory')],
        };
      }
      case 'settings':
        return {
          meta: 'status',
          content: this.t('chat.status.settings', {
            mode: this.state.settings.appMode,
            lang: this.state.settings.locale,
            theme: this.state.settings.theme,
            hotkey: this.state.settings.hotkey,
          }),
          actions: [chip('settings:appearance', 'panel', 'chat.action.openModelSettings')],
        };
      case 'version':
        return {
          meta: 'status',
          content: this.t('chat.status.version'),
          actions: [chip('settings:about', 'panel', 'chat.action.openPrivacySettings')],
        };
      case 'storage': {
        let bytes = 0;
        try {
          bytes = JSON.stringify(this.state).length;
        } catch {
          bytes = 0;
        }
        const kb = Math.round(bytes / 1024);
        const pct = Math.round((bytes / (5 * 1024 * 1024)) * 1000) / 10;
        return { meta: 'status', content: this.t('chat.status.storage', { kb, pct }) };
      }
      case 'dataLocation':
        return { meta: 'status', content: this.t('chat.status.dataLocation') };
      case 'audit':
        return {
          meta: 'status',
          content: this.t('chat.status.audit', {
            n: this.state.audit.length,
            ok: this.state.auditVerdict?.ok === false ? this.t('chat.status.auditBad') : this.t('chat.status.auditOk'),
          }),
          actions: [chip('observability', 'route', 'chat.action.openTasks')],
        };
      case 'errors': {
        const unread = this.state.notifications.filter((n) => !n.read).length;
        return { meta: 'status', content: this.t('chat.status.errors', { n: unread }) };
      }
      case 'backups': {
        if (this.state.backups.length === 0) {
          return {
            meta: 'status',
            content: this.t('chat.status.backups.none'),
            actions: [chip('settings:backup', 'panel', 'chat.action.openBackupSettings')],
          };
        }
        const latest = this.state.backups[this.state.backups.length - 1];
        const when = latest?.createdAt
          ? new Intl.DateTimeFormat(this.state.settings.locale === 'zh' ? 'zh-CN' : 'en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }).format(latest.createdAt)
          : '—';
        return {
          meta: 'status',
          content: this.t('chat.status.backups', { n: this.state.backups.length, latest: when }),
          actions: [chip('settings:backup', 'panel', 'chat.action.openBackupSettings')],
        };
      }
      case 'diagnostics':
        return {
          meta: 'status',
          content: this.t('chat.status.diagnostics'),
          actions: [chip('settings:diagnostics', 'panel', 'chat.action.openPrivacySettings')],
        };
      case 'lastTask': {
        const task = this.state.tasks[this.state.tasks.length - 1];
        if (!task) return { meta: 'status', content: this.t('chat.status.lastTask.none') };
        return {
          meta: 'status',
          content: this.t('chat.status.lastTask', { title: task.title, status: this.t(`status.${task.status}`) }),
          taskIds: [task.id],
          actions: [chip(`task:${task.id}`, 'panel', 'chat.action.openTask')],
        };
      }
      default:
        return { meta: 'notice', content: this.t('chat.ackReply') };
    }
  }

  /** Stop / continue / retry — always echo the exact target, never act on an unnamed default. */
  private commandAnswer(id: CommandId): {
    meta: NonNullable<Message['meta']>;
    content: string;
    actions?: ChatAction[];
  } {
    const sessionId = this.state.ui.selectedSessionId;
    const sessionPending = (this.state.runtime.pending ?? []).filter((p) => p.sessionId === sessionId);
    if (id === 'stop') {
      const pending = sessionPending[sessionPending.length - 1];
      if (pending) {
        const what = pending.prompt.length > 40 ? `${pending.prompt.slice(0, 40)}…` : pending.prompt;
        this.stopGeneration(sessionId ?? '');
        return { meta: 'notice', content: this.t('chat.cmd.stopped', { what }) };
      }
      const running = this.state.tasks.filter((t) => t.sessionId === sessionId && activeTaskStatuses.includes(t.status));
      const task = running[running.length - 1];
      if (task) {
        this.cancelTask(task.id, 'user.cancelled');
        return { meta: 'notice', content: this.t('chat.cmd.cancelled', { what: task.title }) };
      }
      return { meta: 'notice', content: this.t('chat.cmd.nothingToStop') };
    }
    if (id === 'continue') {
      const paused = this.state.tasks.filter((t) => t.sessionId === sessionId && t.status === 'paused');
      const task = paused[paused.length - 1];
      if (task) {
        this.resumeTask(task.id);
        return { meta: 'notice', content: this.t('chat.cmd.continued', { what: task.title }) };
      }
      return { meta: 'notice', content: this.t('chat.cmd.nothingToContinue') };
    }
    // retry
    const failed = this.state.tasks.filter((t) => t.sessionId === sessionId && ['failed', 'rolledBack', 'rollbackFailed'].includes(t.status));
    const task = failed[failed.length - 1];
    if (task) {
      this.retryTask(task.id);
      return { meta: 'notice', content: this.t('chat.cmd.retried', { what: task.title }) };
    }
    return { meta: 'notice', content: this.t('chat.cmd.nothingToRetry') };
  }

  /**
   * Open a whitelisted desktop app (WeChat / QQ) through the shell. The store never
   * talks to the OS itself: the renderer's shell command does, and the result is
   * reported honestly in the transcript + audit. Nothing is sent automatically.
   */
  async openApp(app: 'wechat' | 'qq'): Promise<boolean> {
    const label = app === 'wechat' ? 'WeChat' : 'QQ';
    let ok = false;
    try {
      ok = Boolean(await this.shellCommands.openApp?.(app));
    } catch {
      ok = false;
    }
    const sessionId = this.state.ui.selectedSessionId ?? this.newSession();
    this.state.messages = [
      ...this.state.messages,
      {
        id: makeId('msg'),
        sessionId,
        role: 'assistant',
        meta: 'notice',
        content: ok ? this.t('chat.app.opened', { app: label }) : this.t('chat.app.unavailable', { app: label }),
        attachments: [],
        createdAt: Date.now(),
      },
    ];
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'app.open',
      resource: app,
      params: { app },
      result: ok ? 'success' : 'failure',
      ...(ok ? {} : { errorCode: 'APP_UNAVAILABLE' }),
    });
    this.touch();
    return ok;
  }

  /** Register composer-picked bytes for a connector step; returns only safe metadata. */
  registerLocalAttachment(input: { name: string; mime: string; size: number; base64: string }):
    | { ok: true; attachment: LocalAttachmentMeta }
    | { ok: false; errorCode: LocalAttachmentErrorCode } {
    const result = this.localAttachments.register(input);
    return result.ok ? { ok: true, attachment: result.meta } : result;
  }

  /** Release a local attachment's bytes (after send/cancel/replacement). */
  dropLocalAttachment(id: string): void {
    this.localAttachments.drop(id);
  }

  /** True when bytes for this local attachment reference are in memory. */
  localAttachmentAvailable(id: string): boolean {
    return Boolean(this.localAttachments.get(id));
  }

  /**
   * Local attachment references on a task's steps whose bytes are not in memory.
   * After an app restart these are exactly the files the user must re-attach.
   */
  missingLocalAttachmentsForTask(taskId: string): LocalAttachmentMeta[] {
    const task = this.task(taskId);
    if (!task) return [];
    // Only tasks that can still continue need the user's help; a succeeded task is done.
    const needsAction = ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused', 'failed', 'timedOut'];
    if (!needsAction.includes(task.status)) return [];
    const missing = new Map<string, LocalAttachmentMeta>();
    for (const step of task.steps) {
      if (step.status === 'done' || step.status === 'skipped') continue;
      const meta = step.input?.localAttachment as LocalAttachmentMeta | undefined;
      if (meta && typeof meta === 'object' && typeof meta.id === 'string' && !missing.has(meta.id) && !this.localAttachments.get(meta.id)) {
        missing.set(meta.id, meta);
      }
    }
    return [...missing.values()];
  }

  /**
   * Re-attach the same file for a pending attachment reference after a restart.
   * The registry verifies name/MIME/kind/size and the recorded SHA-256, so a different
   * file is rejected with ATT_HASH_MISMATCH. Audit records metadata only.
   */
  reattachLocalAttachment(
    meta: LocalAttachmentMeta,
    input: { name: string; mime: string; size: number; base64: string },
  ): { ok: true; attachment: LocalAttachmentMeta } | { ok: false; errorCode: LocalAttachmentErrorCode } {
    const result = this.localAttachments.restore(meta, input);
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'attachment.restore',
      resource: String(meta.id),
      params: { name: String(meta.name ?? '').slice(0, 120), size: Number(meta.size) || 0, ok: result.ok },
      result: result.ok ? 'success' : 'failure',
      ...(result.ok ? {} : { errorCode: result.errorCode }),
    });
    this.touch();
    return result.ok ? { ok: true, attachment: result.meta } : result;
  }

  sendPrompt(
    text: string,
    agentId?: string,
    force?: 'task' | 'answer',
    options?: { intentId?: string; flowId?: string; localAttachment?: LocalAttachmentMeta; attachments?: Attachment[] },
  ): string | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const sessionId = this.state.ui.selectedSessionId ?? this.newSession();
    // No explicit agent: the session's executor (or the best employee for the request).
    const resolvedAgentId = agentId ?? this.resolveAgentFor(trimmed, sessionId);
    // Keep only the metadata the Attachment type declares; never File objects or bytes.
    const attachments: Attachment[] = (options?.attachments ?? []).slice(0, 10).map((attachment) => ({
      id: String(attachment.id ?? ''),
      name: String(attachment.name ?? '').slice(0, 180),
      mime: String(attachment.mime ?? '').slice(0, 120),
      size: Number.isFinite(attachment.size) ? Number(attachment.size) : 0,
      ...(attachment.textPreview ? { textPreview: String(attachment.textPreview).slice(0, 4000) } : {}),
    }));

    const route: RouteRef = force === 'task' ? { kind: 'task' } : force === 'answer' ? { kind: 'question' } : routeMessage(trimmed);
    if (route.kind !== 'task') {
      // Answered, not planned: no task, no plan, no policy check. A reply may carry
      // actions/cards, but approvals are never among them — they are explicit cards.
      const answer = this.answerForRoute(route, trimmed, resolvedAgentId);
      const userMessage: Message = { id: makeId('msg'), sessionId, role: 'user', content: trimmed, attachments, createdAt: Date.now() };
      // A knowledge question goes to the configured model (free-form answer). The user
      // message is written once; the assistant slot is a placeholder that is replaced
      // in place when the model answers (or with the honest fallback).
      if (route.kind === 'question' && this.modelPort.answer && this.modelPort.available()) {
        const placeholderId = makeId('msg');
        this.state.messages = [
          ...this.state.messages,
          userMessage,
          {
            id: placeholderId,
            sessionId,
            role: 'assistant',
            meta: 'notice',
            content: this.t('chat.thinking'),
            attachments: [],
            createdAt: Date.now() + 1,
          } as Message,
        ];
        this.touch();
        void this.answerQuestionWithModel(placeholderId, trimmed, resolvedAgentId);
        return null;
      }
      this.state.messages = [
        ...this.state.messages,
        userMessage,
        {
          id: makeId('msg'),
          sessionId,
          role: 'assistant',
          meta: answer.meta,
          content: answer.content,
          attachments: [],
          createdAt: Date.now() + 1,
          actions: answer.actions,
          approvalIds: answer.approvalIds,
          taskIds: answer.taskIds,
        } as Message,
      ];
      this.touch();
      return null;
    }
    const planId = makeId('plan');
    const taskId = makeId('task');

    const userMessage: Message = {
      id: makeId('msg'),
      sessionId,
      role: 'user',
      content: trimmed,
      attachments,
      createdAt: Date.now(),
    };
    this.state.messages = [...this.state.messages, userMessage];
    this.state.sessions = this.state.sessions.map((session) =>
      session.id === sessionId
        ? { ...session, title: session.title === this.t('chat.newChat') ? trimmed.slice(0, 60) : session.title, draft: '', updatedAt: Date.now() }
        : session,
    );

    this.state.runtime.jobs = [
      ...this.state.runtime.jobs,
      { id: makeId('job'), kind: 'plan', taskId, dueAt: Date.now() + 700 },
    ];
    this.state.runtime.pending = [
      ...(this.state.runtime.pending ?? []),
      {
        taskId,
        planId,
        sessionId,
        prompt: trimmed,
        agentId: resolvedAgentId,
        ...(options?.intentId ? { intentId: options.intentId } : {}),
        ...(options?.flowId ? { flowId: options.flowId } : {}),
        ...(options?.localAttachment ? { localAttachment: options.localAttachment } : {}),
      },
    ];
    this.touch();
    return taskId;
  }

  /** Freeze the visible answer: the text stays, no further characters appear. */
  markMessageStopped(messageId: string): void {
    this.state.messages = this.state.messages.map((message) =>
      message.id === messageId ? { ...message, stopped: true } : message,
    );
    this.touch();
  }

  /**
   * "Stop generating": aborts a plan that has not been materialised yet, or
   * freezes the last answer. Execution already in flight is stopped through
   * `cancelTask`, because stopping generation and stopping work are different
   * promises and the UI must not blur them.
   */
  stopGeneration(sessionId: string): void {
    const pending = (this.state.runtime.pending ?? []).find((entry) => entry.sessionId === sessionId);
    if (pending) {
      this.state.runtime.jobs = this.state.runtime.jobs.filter((job) => job.taskId !== pending.taskId);
      this.state.runtime.pending = (this.state.runtime.pending ?? []).filter((entry) => entry.taskId !== pending.taskId);
      this.state.messages = [
        ...this.state.messages,
        {
          id: makeId('msg'),
          sessionId,
          role: 'assistant',
          content: this.t('chat.emptyStop'),
          attachments: [],
          createdAt: Date.now(),
          stopped: true,
        },
      ];
      this.touch();
      return;
    }
    const last = [...this.state.messages].reverse().find((message) => message.sessionId === sessionId && message.role === 'assistant');
    if (last) this.markMessageStopped(last.id);
  }

  /** True while a plan is being produced for the session. */
  isPlanning(sessionId: string): boolean {
    return (this.state.runtime.pending ?? []).some((entry) => entry.sessionId === sessionId);
  }

  /** The live task a session is currently working on, if any. */
  activeTaskForSession(sessionId: string): Task | undefined {
    return [...this.state.tasks]
      .reverse()
      .find((task) => task.sessionId === sessionId && activeTaskStatuses.includes(task.status));
  }

  /**
   * Ask the configured provider which catalogue intent fits, then hand off to the
   * normal materialiser. Any failure (transport, malformed answer, unknown intent)
   * falls back to the deterministic planner — the product never blocks on a model.
   */
  /**
   * Replace the thinking placeholder with the model's free-form answer (or the honest
   * "the model did not answer" fallback). The answer is text only — it can never carry
   * actions, approvals or task links, so a model cannot drive the UI.
   */
  private async answerQuestionWithModel(messageId: string, prompt: string, agentId: string): Promise<void> {
    const exists = this.state.messages.some((message) => message.id === messageId);
    if (!exists) return;
    let result = null;
    try {
      result = (await this.modelPort.answer?.({ prompt, locale: this.state.settings.locale })) ?? null;
    } catch {
      result = null;
    }
    const text = result?.text.trim() ?? '';
    const success = text.length > 0;
    this.state.messages = this.state.messages.map((message) => {
      if (message.id !== messageId) return message;
      if (success) return { ...message, content: text, actions: undefined };
      return {
        ...message,
        content: this.t('chat.answerFailed'),
        actions: [{ id: 'settings:models', kind: 'panel', labelKey: 'chat.action.openModelSettings' }],
      };
    });
    this.record({
      actor: 'system',
      agent: agentId,
      action: 'model.answer',
      resource: result?.providerId ?? this.modelPort.label(),
      params: {
        promptLength: prompt.length,
        latencyMs: result?.latencyMs,
        inputTokens: result?.usage?.inputTokens,
        outputTokens: result?.usage?.outputTokens,
      },
      result: success ? 'success' : 'failure',
      ...(success ? {} : { errorCode: 'MODEL_BAD_RESPONSE' }),
    });
    this.touch();
  }

  private async materialiseWithModel(pending: PendingRequest): Promise<void> {
    let pick = null;
    try {
      pick = await this.modelPort.plan({
        prompt: pending.prompt,
        allowedIntents: INTENTS.map((intent) => intent.id),
        catalogue: INTENTS.filter((intent) => intent.id !== 'generic').map((intent) => ({
          id: intent.id,
          title: this.t(intent.titleKey),
          summary: intent.keywords.slice(0, 4).join(', '),
        })),
      });
    } catch {
      pick = null;
    }
    if (!pick) {
      this.record({
        actor: 'system',
        agent: pending.agentId,
        action: 'model.plan.fallback',
        resource: this.modelPort.label(),
        params: { promptLength: pending.prompt.length },
        result: 'failure',
        errorCode: 'MODEL_BAD_RESPONSE',
      });
      this.materialisePlan(pending);
      return;
    }
    this.record({
      actor: 'system',
      agent: pending.agentId,
      action: 'model.plan',
      resource: pick.providerId,
      params: {
        intentId: pick.intentId,
        rejectedReason: pick.rejectedReason,
        latencyMs: pick.latencyMs,
        inputTokens: pick.usage?.inputTokens,
        outputTokens: pick.usage?.outputTokens,
      },
      result: pick.rejectedReason ? 'failure' : 'success',
    });
    this.materialisePlan(pending, {
      intentId: pick.rejectedReason ? undefined : pick.intentId,
      prose: pick.prose,
      ...(pick.questions && pick.questions.length > 0 && !pick.rejectedReason ? { questions: pick.questions } : {}),
    });
  }

  /**
   * Deterministic clarification (RFC-005): a bare "帮我看看" has no object to plan
   * against. Only a few explicit vague phrasings ask; everything else plans as before.
   */
  private clarifyQuestions(prompt: string, pending?: PendingRequest): { text: string; options?: string[] }[] {
    const normalised = normaliseText(prompt);
    const vague = new Set([
      '帮我看看', '看看', '看看这个', '看一下', '帮我看一下', '处理一下', '帮我处理', '处理下',
      '帮我整理', '整理一下', '弄一下', '帮我弄', '帮我搞定', '搞定一下', '帮我一下', '帮我',
      'help', 'helpme', 'dothis', 'dosomething', 'lookatthis',
    ]);
    if (!vague.has(normalised)) return [];
    return [
      {
        text: this.t('chat.clarify.whatToDo'),
        options: [
          this.t('chat.clarify.option.review'),
          this.t('chat.clarify.option.inbox'),
          this.t('chat.clarify.option.report'),
          this.t('chat.clarify.option.backup'),
        ],
      },
    ];
  }

  /** Clarification for a WeChat draft command: recipient and text are never defaulted. */
  private wechatClarifyQuestions(prompt: string): { text: string; options?: string[] }[] {
    if (detectIntent(prompt).intent.id !== 'wechatDraft') return [];
    const parsed = parseWechatCommand(prompt);
    const questions: { text: string; options?: string[] }[] = [];
    if (!parsed.target) questions.push({ text: this.t('chat.clarify.wechatTarget') });
    if (!parsed.message) questions.push({ text: this.t('chat.clarify.wechatMessage') });
    return questions;
  }

  /**
   * Issue commands need a repository; create needs a title; comment/close need the issue
   * number; comment also needs its text. Nothing is ever defaulted.
   */
  private issueClarifyQuestions(prompt: string): { text: string; options?: string[] }[] {
    const intentId = detectIntent(prompt).intent.id;
    const questions: { text: string; options?: string[] }[] = [];
    if (intentId === 'giteaIssues') {
      if (!parseIssueThreadCommand(prompt).repo) questions.push({ text: this.t('chat.clarify.giteaRepo') });
      return questions;
    }
    if (intentId === 'giteaCloseIssue') {
      const parsed = parseIssueThreadCommand(prompt);
      if (!parsed.repo) questions.push({ text: this.t('chat.clarify.giteaRepo') });
      if (parsed.number === undefined) questions.push({ text: this.t('chat.clarify.issueNumber') });
      return questions;
    }
    if (intentId === 'mergePr') {
      const parsed = parsePrCommand(prompt);
      if (!parsed.repo) questions.push({ text: this.t('chat.clarify.issueRepo') });
      if (parsed.number === undefined) questions.push({ text: this.t('chat.clarify.prNumber') });
      return questions;
    }
    if (intentId === 'labelIssue') {
      const parsed = parseIssueThreadCommand(prompt);
      const labels = parseIssueLabels(prompt);
      if (!parsed.repo) questions.push({ text: this.t('chat.clarify.issueRepo') });
      if (parsed.number === undefined) questions.push({ text: this.t('chat.clarify.issueNumber') });
      if (labels.length === 0) questions.push({ text: this.t('chat.clarify.issueLabels') });
      return questions;
    }
    if (intentId === 'commentIssue' || intentId === 'closeIssue') {
      const parsed = parseIssueThreadCommand(prompt);
      if (!parsed.repo) questions.push({ text: this.t('chat.clarify.issueRepo') });
      if (parsed.number === undefined) questions.push({ text: this.t('chat.clarify.issueNumber') });
      if (intentId === 'commentIssue' && !parsed.body) questions.push({ text: this.t('chat.clarify.issueComment') });
      return questions;
    }
    if (intentId !== 'createIssue' && intentId !== 'listIssues') return [];
    const parsed = parseIssueCommand(prompt);
    if (!parsed.repo) questions.push({ text: this.t('chat.clarify.issueRepo') });
    if (intentId === 'createIssue' && !parsed.title) questions.push({ text: this.t('chat.clarify.issueTitle') });
    return questions;
  }

  private intentClarifyQuestions(prompt: string, pending?: PendingRequest): { text: string; options?: string[] }[] {
    // A valid compound plan is already complete for every segment; asking a single-intent
    // question would answer only half of it.
    if (splitCompoundPrompt(prompt)) return [];
    const qq = this.qqClarifyQuestions(prompt, pending?.localAttachment);
    if (qq.length > 0) return qq;
    const wechat = this.wechatClarifyQuestions(prompt);
    if (wechat.length > 0) return wechat;
    const notion = this.notionClarifyQuestions(prompt);
    if (notion.length > 0) return notion;
    return this.issueClarifyQuestions(prompt);
  }

  /** Notion read commands need their search text / database name from the user, never defaults. */
  private notionClarifyQuestions(prompt: string): { text: string; options?: string[] }[] {
    const intentId = detectIntent(prompt).intent.id;
    const questions: { text: string; options?: string[] }[] = [];
    if (intentId === 'searchNotion' && !parseNotionQuery(prompt).query) questions.push({ text: this.t('chat.clarify.notionQuery') });
    if (intentId === 'queryNotion' && !parseNotionDatabase(prompt).database) questions.push({ text: this.t('chat.clarify.notionDatabase') });
    return questions;
  }

  /**
   * A QQ message command needs a recipient and a message from the user — never template
   * defaults. Whatever the command is missing is asked as a clarification before a plan
   * exists (and before any approval can be raised).
   */
  private qqClarifyQuestions(prompt: string, localAttachment?: LocalAttachmentMeta): { text: string; options?: string[] }[] {
    const intentId = detectIntent(prompt).intent.id;
    const questions: { text: string; options?: string[] }[] = [];
    if (intentId === 'sendQQImage') {
      const parsed = parseQQImageCommand(prompt);
      if (!parsed.target) questions.push({ text: this.t(parsed.group ? 'chat.clarify.qqGroup' : 'chat.clarify.qqTarget') });
      if (!parsed.imageUrl && localAttachment?.kind !== 'image') questions.push({ text: this.t('chat.clarify.qqImage') });
      return questions;
    }
    if (intentId === 'sendQQFile') {
      const parsed = parseQQFileCommand(prompt);
      if (!parsed.target) questions.push({ text: this.t(parsed.group ? 'chat.clarify.qqGroup' : 'chat.clarify.qqTarget') });
      if (localAttachment?.kind !== 'file') questions.push({ text: this.t('chat.clarify.qqFile') });
      return questions;
    }
    if (intentId !== 'sendQQMessage') return [];
    const parsed = parseQQCommand(prompt);
    if (!parsed.target) {
      questions.push({ text: this.t(parsed.group ? 'chat.clarify.qqGroup' : 'chat.clarify.qqTarget') });
    }
    if (!parsed.message) questions.push({ text: this.t('chat.clarify.qqMessage') });
    return questions;
  }

  /**
   * Park the task in `awaitingInput` with its questions. Nothing runs, no permission is
   * checked and no approval is raised — clarification only collects parameters.
   */
  private raiseClarification(pending: PendingRequest, questions: { text: string; options?: string[] }[]): void {
    const task: Task = {
      id: pending.taskId,
      sessionId: pending.sessionId,
      agentId: pending.agentId,
      title: pending.prompt.length > 60 ? `${pending.prompt.slice(0, 60)}…` : pending.prompt,
      prompt: pending.prompt,
      status: 'queued',
      riskLevel: 'low',
      reversibility: 'reversible',
      steps: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      timeoutAt: Date.now() + 6 * HOUR,
      handoffChain: [pending.agentId],
      hasReversibleSideEffects: false,
      hasCompensableSideEffects: false,
      intentId: 'generic',
      planId: pending.planId,
      ...(pending.flowId ? { flowId: pending.flowId } : {}),
      ...(pending.localAttachment ? { localAttachment: pending.localAttachment } : {}),
      questions: questions.map((question) => ({
        id: makeId('q'),
        text: question.text,
        ...(question.options && question.options.length > 0 ? { options: question.options } : {}),
      })),
    };
    this.state.tasks = [...this.state.tasks, task];
    this.applyTaskEvent(task, 'schedule');
    const planning = this.task(pending.taskId);
    if (planning) this.applyTaskEvent(planning, 'clarify');
    this.state.messages = [
      ...this.state.messages,
      {
        id: makeId('msg'),
        sessionId: pending.sessionId,
        role: 'assistant',
        content: this.t('chat.clarifyIntro'),
        attachments: [],
        createdAt: Date.now(),
      },
    ];
    this.record({
      actor: 'system',
      agent: pending.agentId,
      action: 'task.clarify',
      resource: pending.taskId,
      params: { questions: questions.length },
      result: 'success',
      taskId: pending.taskId,
    });
    this.touch();
  }

  /**
   * The user answered the planner's questions: record the Q&A, plan again with the
   * answer appended to the prompt, and continue through the normal approval path.
   * Returns false if the task is not waiting for input or an answer is empty.
   */
  answerClarification(taskId: string, answers: string[]): boolean {
    const task = this.task(taskId);
    if (!task || task.status !== 'awaitingInput' || !task.questions || task.questions.length === 0) return false;
    const cleaned = task.questions.map((question, index) => (answers[index] ?? '').trim());
    if (cleaned.some((answer) => answer.length === 0)) return false;
    const pairs = task.questions.map((question, index) => `${question.text} ${cleaned[index]}`).join('\n');
    let enriched = `${task.prompt}\n${pairs}`;
    // QQ command clarified piecemeal: rebuild a complete, parseable command from the
    // original prompt plus the missing pieces the user just supplied.
    if (detectIntent(task.prompt).intent.id === 'sendQQMessage') {
      const parsed = parseQQCommand(task.prompt);
      let cursor = 0;
      const target = parsed.target ?? (cleaned[cursor] ?? '');
      if (!parsed.target) cursor += 1;
      const message = parsed.message ?? (cleaned[cursor] ?? '');
      if (target && message) {
        enriched = parsed.group ? `${task.prompt}\n在 QQ 群 ${target} 发消息：${message}` : `${task.prompt}\n给${target}发 QQ 消息：${message}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'sendQQImage') {
      const parsed = parseQQImageCommand(task.prompt);
      let cursor = 0;
      const target = parsed.target ?? (cleaned[cursor] ?? '');
      if (!parsed.target) cursor += 1;
      const localImage = !parsed.imageUrl && task.localAttachment?.kind === 'image';
      const imageUrl = parsed.imageUrl ?? (localImage ? undefined : (cleaned[cursor] ?? ''));
      if (!parsed.imageUrl && !localImage) cursor += 1;
      const caption = parsed.message ?? ((cleaned[cursor] ?? '') || undefined);
      if (target && (imageUrl || localImage)) {
        const suffix = caption ? ` 并说：${caption}` : '';
        const location = imageUrl ? `：${imageUrl}` : '';
        enriched = parsed.group
          ? `${task.prompt}\n在 QQ 群 ${target} 发图片${location}${suffix}`
          : `${task.prompt}\n给${target}发 QQ 图片${location}${suffix}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'sendQQFile') {
      const parsed = parseQQFileCommand(task.prompt);
      let cursor = 0;
      const target = parsed.target ?? (cleaned[cursor] ?? '');
      if (!parsed.target) cursor += 1;
      const caption = parsed.message ?? ((cleaned[cursor] ?? '') || undefined);
      if (target && task.localAttachment?.kind === 'file') {
        const suffix = caption ? ` 并说：${caption}` : '';
        enriched = parsed.group
          ? `${task.prompt}\n在 QQ 群 ${target} 发文件${suffix}`
          : `${task.prompt}\n给${target}发 QQ 文件${suffix}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'wechatDraft') {
      const parsed = parseWechatCommand(task.prompt);
      let cursor = 0;
      const target = parsed.target ?? (cleaned[cursor] ?? '');
      if (!parsed.target) cursor += 1;
      const message = parsed.message ?? (cleaned[cursor] ?? '');
      if (target && message) enriched = `${task.prompt}\n给${target}发微信消息：${message}`;
    } else if (detectIntent(task.prompt).intent.id === 'createIssue') {
      const parsed = parseIssueCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      const title = parsed.title ?? (cleaned[cursor] ?? '');
      if (repo && title) {
        const body = parsed.body ? `\n正文：${parsed.body}` : '';
        enriched = `${task.prompt}\n给 ${repo} 提个 issue：${title}${body}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'listIssues') {
      const parsed = parseIssueCommand(task.prompt);
      const repo = parsed.repo ?? (cleaned[0] ?? '');
      if (repo) enriched = `${task.prompt}\n看看 ${repo} 的 issue`;
    } else if (detectIntent(task.prompt).intent.id === 'commentIssue') {
      const parsed = parseIssueThreadCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      let number = parsed.number;
      if (number === undefined) {
        const raw = cleaned[cursor] ?? '';
        const digits = /(\d{1,6})/.exec(raw);
        if (digits) number = Number(digits[1]);
        cursor += 1;
      }
      const body = parsed.body ?? (cleaned[cursor] ?? '');
      if (repo && number !== undefined && body) {
        enriched = `给 ${repo} 的 issue ${number} 评论：${body}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'closeIssue') {
      const parsed = parseIssueThreadCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      let number = parsed.number;
      if (number === undefined) {
        const raw = cleaned[cursor] ?? '';
        const digits = /(\d{1,6})/.exec(raw);
        if (digits) number = Number(digits[1]);
      }
      if (repo && number !== undefined) {
        const reason = parsed.stateReason ? ` 原因：${parsed.stateReason}` : '';
        enriched = `关闭 ${repo} 的 issue ${number}${reason}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'labelIssue') {
      const parsed = parseIssueThreadCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      let number = parsed.number;
      if (number === undefined) {
        const raw = cleaned[cursor] ?? '';
        const digits = /(\d{1,6})/.exec(raw);
        if (digits) number = Number(digits[1]);
        cursor += 1;
      }
      let labels = parseIssueLabels(task.prompt);
      if (labels.length === 0) labels = parseIssueLabels(`标签：${cleaned[cursor] ?? ''}`);
      if (repo && number !== undefined && labels.length > 0) {
        enriched = `给 ${repo} 的 issue ${number} 加标签 ${labels.join(', ')}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'giteaIssues') {
      const raw = (cleaned[0] ?? '').replace(/^[「『""“”']+|[」』""“”']+$/g, '').trim();
      if (raw) enriched = `看看 gitea 仓库 ${raw} 的 issue`;
    } else if (detectIntent(task.prompt).intent.id === 'giteaCloseIssue') {
      const parsed = parseIssueThreadCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      let number = parsed.number;
      if (number === undefined) {
        const raw = cleaned[cursor] ?? '';
        const digits = /(\d{1,6})/.exec(raw);
        if (digits) number = Number(digits[1]);
      }
      if (repo && number !== undefined) enriched = `关闭 gitea 仓库 ${repo} 的 issue ${number}`;
    } else if (detectIntent(task.prompt).intent.id === 'mergePr') {
      const parsed = parsePrCommand(task.prompt);
      let cursor = 0;
      const repo = parsed.repo ?? (cleaned[cursor] ?? '');
      if (!parsed.repo) cursor += 1;
      let number = parsed.number;
      if (number === undefined) {
        const raw = cleaned[cursor] ?? '';
        const digits = /(\d{1,6})/.exec(raw);
        if (digits) number = Number(digits[1]);
      }
      if (repo && number !== undefined) {
        const method = /(?:squash|压缩)/i.test(task.prompt) ? ' 用 squash' : /(?:rebase|变基)/i.test(task.prompt) ? ' 用 rebase' : '';
        enriched = `合并 ${repo} 的 PR ${number}${method}`;
      }
    } else if (detectIntent(task.prompt).intent.id === 'searchNotion' && !parseNotionQuery(task.prompt).query) {
      const raw = (cleaned[0] ?? '').replace(/^[：:""''“”]+|[。.!！]+$/g, '').trim();
      if (raw) enriched = `搜索 Notion：${raw}`;
    } else if (detectIntent(task.prompt).intent.id === 'queryNotion' && !parseNotionDatabase(task.prompt).database) {
      const raw = (cleaned[0] ?? '').replace(/^[「『""“”']+|[」』""“”']+$/g, '').trim();
      if (raw) enriched = `看看 Notion 数据库 ${raw} 里的记录`;
    }
    this.state.messages = [
      ...this.state.messages,
      { id: makeId('msg'), sessionId: task.sessionId, role: 'user', content: cleaned.join(' / '), attachments: [], createdAt: Date.now() },
    ];
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: 'task.clarify.answer',
      resource: taskId,
      params: { questions: task.questions.length },
      result: 'success',
      taskId,
    });
    if (!this.applyTaskEvent(task, 'answer')) return false;
    this.updateTask(taskId, { prompt: enriched });
    const pending: PendingRequest = {
      taskId,
      planId: task.planId,
      sessionId: task.sessionId,
      prompt: enriched,
      agentId: task.agentId,
      ...(task.flowId ? { flowId: task.flowId } : {}),
      ...(task.localAttachment ? { localAttachment: task.localAttachment } : {}),
    };
    const plan = this.annotateCompoundPlan(
      makePlan(enriched, {
        agentId: task.agentId,
        provider: deterministicProvider,
        policy: this.policyFor(task.agentId),
        now: Date.now(),
        idFactory: (prefix) => makeId(prefix),
        ...(task.localAttachment ? { localAttachment: task.localAttachment } : {}),
      }),
    );
    const finalPlan: Plan = { ...plan, id: task.planId };
    this.updateTask(taskId, {
      ...this.taskPlanFields(finalPlan),
      questions: undefined,
    });
    this.commitPlan(taskId, pending, finalPlan);
    this.touch();
    return true;
  }

  /** Compound plans compose their visible title from the segment intent titles. */
  private annotateCompoundPlan(plan: Plan): Plan {
    if (plan.intentId !== 'compound') return plan;
    const segments = splitCompoundPrompt(plan.prompt);
    if (!segments) return plan;
    const titles = segments.map((segment) => this.t(INTENT_BY_ID.get(segment.intentId)?.titleKey ?? 'intent.compound.title'));
    return { ...plan, titleText: titles.join(' + ') };
  }

  private taskPlanFields(plan: Plan): Pick<Task, 'title' | 'riskLevel' | 'reversibility' | 'steps' | 'intentId'> {
    return {
      title: plan.titleText ?? this.t(plan.titleKey),
      riskLevel: plan.riskLevel,
      reversibility: plan.reversibility,
      steps: plan.steps.map((step) => ({
        id: step.id,
        taskId: plan.id,
        index: step.index,
        intentId: step.intentId,
        titleKey: step.titleKey,
        type: actionDef(step.action).type,
        tool: step.tool,
        service: step.service,
        action: step.action,
        input: step.params,
        status: 'pending' as const,
        riskLevel: step.riskLevel,
        reversibility: step.reversibility,
      })),
      intentId: plan.intentId,
    };
  }

  private materialisePlan(
    pending: PendingRequest,
    choice: { intentId?: string; prose?: string; questions?: string[] } = {},
  ): void {
    const fromModel = (choice.questions ?? []).map((question) => question.trim()).filter((question) => question.length > 0).slice(0, 3);
    const local = this.clarifyQuestions(pending.prompt, pending);
    const questions =
      fromModel.length > 0
        ? fromModel.map((text) => ({ text }))
        : local.length > 0
          ? local
          : this.intentClarifyQuestions(pending.prompt, pending);
    if (questions.length > 0) {
      this.raiseClarification(pending, questions);
      return;
    }
    const plan = this.annotateCompoundPlan(
      makePlan(pending.prompt, {
        agentId: pending.agentId,
        provider: deterministicProvider,
        policy: this.policyFor(pending.agentId),
        now: Date.now(),
        idFactory: (prefix) => makeId(prefix),
        ...(choice.intentId ?? pending.intentId ? { intentId: choice.intentId ?? pending.intentId } : {}),
        ...(choice.prose ? { prose: choice.prose } : {}),
        ...(pending.localAttachment ? { localAttachment: pending.localAttachment } : {}),
      }),
    );
    const finalPlan: Plan = { ...plan, id: pending.planId };
    const task = this.taskFromPlan(finalPlan, pending.sessionId, pending.taskId, pending.flowId, pending.localAttachment);
    this.state.tasks = [...this.state.tasks, task];
    this.commitPlan(pending.taskId, pending, finalPlan);
  }

  /**
   * Apply a plan to an existing task (queued from materialisePlan, or planning again after
   * a clarification answer): publish the plan, write the chat reply, and enter the
   * approval/confirm/low-risk path from `planning`. A task that is not at `queued` or
   * `planning` is left alone.
   */
  private commitPlan(taskId: string, pending: PendingRequest, finalPlan: Plan): void {
    this.state.plans[finalPlan.id] = finalPlan;
    const existing = this.task(taskId);
    if (!existing) return;
    if (existing.status === 'queued') {
      this.applyTaskEvent(existing, 'schedule');
    }
    const task = this.task(taskId);
    if (!task || task.status !== 'planning') return;
    this.record({
      actor: 'you',
      agent: pending.agentId,
      action: 'task.plan',
      resource: finalPlan.titleKey,
      params: { steps: finalPlan.steps.length, risk: finalPlan.riskLevel },
      result: finalPlan.blocked ? 'blocked' : 'success',
      taskId: task.id,
    });

    const agentName = this.agent(pending.agentId)?.name ?? pending.agentId;
    const hasEarlierAssistant = this.state.messages.some((message) => message.sessionId === pending.sessionId && message.role === 'assistant');
    const intro = finalPlan.blocked
      ? `${this.t('chat.blocked')}. ${this.t('chat.blockedBody', { n: (finalPlan.blocked.stepIndex ?? 0) + 1 })}`
      : finalPlan.needsApproval
        ? this.t('chat.needsApprovalNote')
        : finalPlan.needsConfirm
          ? this.t('chat.needsConfirmNote')
          : `${this.t('chat.executing')}…`;

    const honesty = hasEarlierAssistant ? '' : `\n\n${this.t(finalPlan.chosenBy === 'model' ? 'chat.modelReply' : 'chat.simulatedReply')}`;
    const body = finalPlan.prose ? `${finalPlan.prose}\n\n${intro}` : intro;
    const composed = hasEarlierAssistant ? body : `${body}${honesty}`;
    this.state.messages = [
      ...this.state.messages,
      {
        id: makeId('msg'),
        sessionId: pending.sessionId,
        role: 'assistant',
        content: `${this.t('chat.intentLabel')} “${finalPlan.titleText ?? this.t(finalPlan.titleKey)}” · ${agentName}.\n${composed}`,
        attachments: [],
        createdAt: Date.now(),
        planId: finalPlan.id,
      },
    ];

    if (finalPlan.blocked) {
      this.applyTaskEvent(task, 'cancel', { cancelReason: finalPlan.blocked.errorCode });
      this.record({
        actor: 'system',
        agent: pending.agentId,
        action: finalPlan.blocked.errorCode,
        resource: finalPlan.titleKey,
        params: { reasons: finalPlan.blocked.reasonKeys },
        result: 'blocked',
        taskId: task.id,
        errorCode: finalPlan.blocked.errorCode,
      });
      this.notify({ type: 'redline', titleKey: 'notif.redline', params: { agent: agentName }, sourceRef: { kind: 'task', id: task.id } });
      return;
    }

    if (finalPlan.needsApproval) {
      this.applyTaskEvent(this.task(task.id) as Task, 'planHighRisk');
      this.raiseApprovalForFirstBlockingStep(task);
      return;
    }
    if (finalPlan.needsConfirm) {
      this.applyTaskEvent(this.task(task.id) as Task, 'planMediumRisk');
      return;
    }
    this.applyTaskEvent(this.task(task.id) as Task, 'planLowRisk');
    this.setAgentBusy(task.agentId, true);
    this.scheduleNextStep(task.id);
  }

  private taskFromPlan(plan: Plan, sessionId: string, taskId: string, flowId?: string, localAttachment?: LocalAttachmentMeta): Task {
    const steps: Step[] = plan.steps.map((step) => ({
      id: step.id,
      taskId,
      index: step.index,
      intentId: step.intentId,
      titleKey: step.titleKey,
      type: actionDef(step.action).type,
      tool: step.tool,
      service: step.service,
      action: step.action,
      input: step.params,
      status: 'pending',
      riskLevel: step.riskLevel,
      reversibility: step.reversibility,
    }));
    return {
      id: taskId,
      sessionId,
      agentId: plan.agentId,
      title: plan.titleText ?? this.t(plan.titleKey),
      prompt: plan.prompt,
      status: 'queued',
      riskLevel: plan.riskLevel,
      reversibility: plan.reversibility,
      steps,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      timeoutAt: Date.now() + 6 * HOUR,
      handoffChain: [plan.agentId],
      hasReversibleSideEffects: false,
      hasCompensableSideEffects: false,
      intentId: plan.intentId,
      planId: plan.id,
      ...(flowId ? { flowId } : {}),
      ...(localAttachment ? { localAttachment } : {}),
    };
  }

  /* ------------------------------------------------------------ task flow */

  private applyTaskEvent(task: Task, event: string, patch: Partial<Task> = {}): boolean {
    const ctx: TaskCtx = defaultTaskCtx({
      reversibility: task.reversibility,
      hasReversibleSideEffects: task.hasReversibleSideEffects,
      hasCompensableSideEffects: task.hasCompensableSideEffects,
      prePauseState: task.prePauseState,
    });
    const result = taskMachine.send(task.status, event, ctx);
    if (!result.ok) return false;
    this.state.tasks = this.state.tasks.map((entry) =>
      entry.id === task.id ? { ...entry, ...patch, status: result.to as TaskStatus, updatedAt: Date.now() } : entry,
    );
    return true;
  }

  private updateTask(taskId: string, patch: Partial<Task>): void {
    this.state.tasks = this.state.tasks.map((task) => (task.id === taskId ? { ...task, ...patch, updatedAt: Date.now() } : task));
  }

  private updateStep(taskId: string, stepIndex: number, patch: Partial<Step>): void {
    this.state.tasks = this.state.tasks.map((task) =>
      task.id === taskId
        ? { ...task, steps: task.steps.map((step) => (step.index === stepIndex ? { ...step, ...patch } : step)), updatedAt: Date.now() }
        : task,
    );
  }

  private scheduleNextStep(taskId: string): void {
    const task = this.task(taskId);
    if (!task || task.status !== 'executing') return;
    if (task.steps.some((step) => step.status === 'awaitingApproval' || step.status === 'running')) return;
    const next = task.steps.find((step) => step.status === 'pending');
    if (!next) {
      this.finishTask(taskId, 'succeeded');
      return;
    }

    // TOCTOU: re-check the same request with the same policy before acting (§8.3).
    const decision = authorize(
      {
        agentId: task.agentId,
        service: next.service,
        action: next.action,
        resource: String(next.input.repo ?? next.input.path ?? next.input.query ?? next.service),
        params: next.input,
        type: next.type,
      },
      this.policyFor(task.agentId),
    );
    if (decision.verdict === 'block') {
      this.record({
        actor: 'system',
        agent: task.agentId,
        action: next.action,
        resource: String(next.input.repo ?? next.service),
        params: next.input,
        result: 'blocked',
        taskId,
        stepId: next.id,
        errorCode: decision.errorCode,
      });
      this.failTask(taskId, next.id, decision.errorCode ?? 'SEC_REDLINE_BLOCKED');
      return;
    }
    if (decision.verdict === 'approve' || decision.verdict === 'confirm') {
      // An explicitly granted approval (user just approved this exact snapshot) lets the
      // step run; everything else still raises an approval card.
      if (!next.approvalGranted) {
        this.raiseApproval(task, next, decision.riskLevel, decision.reversibility);
        return;
      }
    }

    this.updateStep(taskId, next.index, { status: 'running', startedAt: Date.now(), approvalGranted: false });
    this.state.runtime.jobs = [
      ...this.state.runtime.jobs,
      { id: makeId('job'), kind: 'step', taskId, stepIndex: next.index, dueAt: Date.now() + 900 + next.index * 220 },
    ];
    this.touch();
  }

  private raiseApprovalForFirstBlockingStep(task: Task): void {
    const step = task.steps.find((entry) => {
      const decision = authorize(
        {
          agentId: task.agentId,
          service: entry.service,
          action: entry.action,
          resource: String(entry.input.repo ?? entry.input.path ?? entry.service),
          params: entry.input,
          type: entry.type,
        },
        this.policyFor(task.agentId),
      );
      return decision.verdict === 'approve' || decision.verdict === 'confirm';
    });
    if (step) this.raiseApproval(task, step, step.riskLevel, step.reversibility);
  }

  private raiseApproval(task: Task, step: Step, risk: RiskLevel, reversibility: Task['reversibility']): void {
    const snapshot: ApprovalSnapshot = {
      id: makeId('snap'),
      taskId: task.id,
      stepId: step.id,
      dryRunParams: step.input,
      hash: fingerprint(step.input),
      version: 1,
      createdAt: Date.now(),
      expired: false,
    };
    const approval: Approval = {
      id: makeId('appr'),
      taskId: task.id,
      stepId: step.id,
      agentId: task.agentId,
      riskLevel: risk,
      reversibility,
      status: 'pending',
      deadlineAt: Date.now() + this.state.settings.approvalTimeoutMs,
      snapshotId: snapshot.id,
      createdAt: Date.now(),
    };
    this.state.snapshots = [...this.state.snapshots, snapshot];
    this.state.approvals = [...this.state.approvals, approval];
    this.updateStep(task.id, step.index, { status: 'awaitingApproval', approvalSnapshotId: snapshot.id });
    if (task.status === 'executing') this.applyTaskEvent(task, 'stepRisk');
    this.record({
      actor: 'system',
      agent: task.agentId,
      action: 'approval.raise',
      resource: approval.id,
      params: { action: step.action, risk },
      result: 'pending',
      taskId: task.id,
      stepId: step.id,
    });
    this.notify({
      type: approval.riskLevel === 'high' ? 'approval' : 'info',
      titleKey: 'notif.approval',
      params: { agent: this.agent(task.agentId)?.name ?? task.agentId, action: step.titleKey },
      sourceRef: { kind: 'approval', id: approval.id },
    });
    this.touch();
  }

  private finishTask(taskId: string, status: 'succeeded' | 'failed' | 'timedOut'): void {
    const task = this.task(taskId);
    if (!task) return;
    const event = status === 'succeeded' ? 'complete' : status === 'failed' ? 'fail' : 'timeout';
    this.applyTaskEvent(task, event);
    if (status === 'succeeded') {
      const doneTask = this.task(taskId);
      if (doneTask) this.setAgentBusy(doneTask.agentId, false);
      this.notify({
        type: 'taskDone',
        titleKey: 'notif.taskDone',
        params: { task: task.title },
        sourceRef: { kind: 'task', id: task.id },
      });
    }
    this.afterTaskSettled(taskId);
  }

  private failTask(taskId: string, stepId: string, errorCode: string): void {
    const current = this.task(taskId);
    if (!current) return;
    this.applyTaskEvent(current, 'fail');
    const index = current.steps.findIndex((step) => step.id === stepId);
    if (index >= 0) {
      this.updateStep(taskId, index, { status: 'failed', errorCode, finishedAt: Date.now() });
    }
    this.notify({
      type: 'taskFailed',
      titleKey: 'notif.taskFailed',
      params: { task: this.task(taskId)?.title ?? taskId },
      sourceRef: { kind: 'task', id: taskId },
    });
    this.afterTaskSettled(taskId);
  }

  private afterTaskSettled(taskId: string): void {
    // Only step/plan work is cancelled here; a rollback or compensation job that
    // was just scheduled must survive, otherwise the task sticks in 回滚中/补偿中.
    this.state.runtime.jobs = this.state.runtime.jobs.filter(
      (job) => !(job.taskId === taskId && (job.kind === 'step' || job.kind === 'plan')),
    );
    const task = this.task(taskId);
    if (task) this.setAgentBusy(task.agentId, false);
    this.touch();
  }

  private setAgentBusy(agentId: string, busy: boolean): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const result = agentMachine.send(agent.status, busy ? 'receiveTask' : 'taskDone', defaultAgentCtx());
    if (!result.ok) return;
    this.state.agents = this.state.agents.map((entry) =>
      entry.id === agentId
        ? { ...entry, status: result.to as Agent['status'], completedToday: busy ? entry.completedToday : entry.completedToday + 1 }
        : entry,
    );
  }

  confirmTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (this.applyTaskEvent(task, 'confirm')) {
      this.setAgentBusy(task.agentId, true);
      this.scheduleNextStep(taskId);
    }
    this.touch();
  }

  rejectTask(taskId: string, reason = 'user.rejected'): void {
    const task = this.task(taskId);
    if (!task) return;
    this.applyTaskEvent(task, 'reject', { cancelReason: reason });
    this.afterTaskSettled(taskId);
  }

  pauseTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    const prePauseState =
      task.status === 'awaitingApproval' || task.status === 'inApproval'
        ? 'awaitingApproval'
        : task.status === 'awaitingInput'
          ? 'awaitingInput'
          : task.status === 'executing'
            ? 'executing'
            : 'other';
    this.applyTaskEvent(task, task.status === 'executing' ? 'pause' : 'estop', { prePauseState });
    this.state.runtime.jobs = this.state.runtime.jobs.filter((job) => job.taskId !== taskId);
    this.touch();
  }

  resumeTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (this.applyTaskEvent(task, 'resume', { prePauseState: undefined })) {
      const resumed = this.task(taskId);
      if (resumed?.status === 'executing') {
        // Re-mark any running step as pending so the scheduler picks it up again.
        this.state.tasks = this.state.tasks.map((entry) =>
          entry.id === taskId
            ? { ...entry, steps: entry.steps.map((step) => (step.status === 'running' ? { ...step, status: 'pending' } : step)) }
            : entry,
        );
        this.scheduleNextStep(taskId);
      }
      // Resuming back into 等待审批 needs no work here: the approval is still open
      // and the user finishes the decision in the Approvals centre.
    }
    this.touch();
  }

  cancelTask(taskId: string, reason = 'user.cancelled'): void {
    const task = this.task(taskId);
    if (!task) return;
    const ok = this.applyTaskEvent(task, 'cancel', { cancelReason: reason });
    if (!ok) return;
    const after = this.task(taskId);
    if (after?.status === 'rollingBack') this.beginCompensation(taskId, 'rollback');
    this.afterTaskSettled(taskId);
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: 'task.cancel',
      resource: task.id,
      params: { reason },
      result: 'success',
      taskId: task.id,
    });
  }

  retryTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (!this.applyTaskEvent(task, 'retry')) return;
    const refreshed = this.task(taskId);
    if (!refreshed) return;
    this.state.tasks = this.state.tasks.map((entry) =>
      entry.id === taskId
        ? { ...entry, steps: entry.steps.map((step) => ({ ...step, status: 'pending', output: undefined, errorCode: undefined, approvalGranted: false })) }
        : entry,
    );
    // A retry re-enters the lifecycle at 排队, so it must be scheduled and planned
    // again before execution; dispatching planLowRisk from 排队 is illegal.
    const requeued = this.task(taskId);
    if (!requeued) return;
    this.applyTaskEvent(requeued, 'schedule');
    const planning = this.task(taskId);
    if (planning) this.applyTaskEvent(planning, 'planLowRisk');
    this.setAgentBusy(task.agentId, true);
    this.scheduleNextStep(taskId);
    this.touch();
  }

  undoTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    // "Undo" on a compensable success means "run the compensating action" (§6.3).
    if (task.status === 'succeeded' && task.reversibility === 'compensable') {
      this.compensateTask(taskId);
      return;
    }
    if (task.reversibility !== 'reversible') {
      this.applyTaskEvent(task, 'undo');
      this.notify({ type: 'taskFailed', titleKey: 'error.ROLLBACK_IRREVERSIBLE', sourceRef: { kind: 'task', id: taskId } });
      this.touch();
      return;
    }
    if (this.applyTaskEvent(task, 'undo')) this.beginCompensation(taskId, 'rollback');
  }

  compensateTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (this.applyTaskEvent(task, 'compensate')) this.beginCompensation(taskId, 'compensate');
  }

  /**
   * §2.5.2 `archive` closes the record. The machine's terminal sentinel is kept
   * as the status (taskMachine.isTerminal) instead of deleting the task, so the
   * audit trail, steps and inputs stay inspectable in Observability; the task
   * lists simply stop showing closed records.
   */
  archiveTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (!this.applyTaskEvent(task, 'archive')) return;
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: 'task.archive',
      resource: task.id,
      params: { from: task.status },
      result: 'success',
      taskId: task.id,
    });
    this.touch();
  }

  /** Failed rollback/compensation hands the record to a human (§6.3). */
  handoffTaskToManual(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    if (!this.applyTaskEvent(task, 'toManual')) return;
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: 'task.toManual',
      resource: task.id,
      params: { from: task.status },
      result: 'success',
      taskId: task.id,
    });
    this.touch();
  }

  private beginCompensation(taskId: string, kind: 'rollback' | 'compensate'): void {
    this.state.runtime.jobs = [
      ...this.state.runtime.jobs,
      { id: makeId('job'), kind, taskId, dueAt: Date.now() + 1400 },
    ];
    this.touch();
  }

  /* ------------------------------------------------------------ approvals */

  openApprovalDetail(approvalId: string): void {
    const approval = this.approval(approvalId);
    if (!approval) return;
    this.state.ui.selectedApprovalId = approvalId;
    if (approval.status === 'pending') {
      const result = approvalMachine.send('pending', 'open', defaultApprovalCtx());
      if (result.ok) {
        this.state.approvals = this.state.approvals.map((entry) => (entry.id === approvalId ? { ...entry, status: 'reviewing' } : entry));
        this.record({
          actor: 'you',
          agent: approval.agentId,
          action: 'approval.open',
          resource: approvalId,
          params: {},
          result: 'pending',
          taskId: approval.taskId,
        });
      }
      const task = this.task(approval.taskId);
      if (task?.status === 'awaitingApproval') this.applyTaskEvent(task, 'openApproval');
    }
    this.touch();
  }

  approve(approvalId: string): { ok: boolean; error?: string } {
    const approval = this.approval(approvalId);
    if (!approval) return { ok: false, error: 'missing' };
    if (this.state.eStop || approval.status === 'frozen') return { ok: false, error: 'APPR_FROZEN' };
    if (approval.status !== 'pending' && approval.status !== 'reviewing') return { ok: false, error: 'terminal' };

    // Opening the detail is part of the path so the task machine can go
    // 等待审批 → 审批中 → 执行中 (the diagram has no direct manual edge).
    this.openApprovalDetail(approvalId);

    // TOCTOU: the snapshot fingerprint must still match the step input (§8.3).
    const snapshot = this.state.snapshots.find((entry) => entry.id === approval.snapshotId);
    const task = this.task(approval.taskId);
    const step = task?.steps.find((entry) => entry.id === approval.stepId);
    if (snapshot && step && fingerprint(step.input) !== snapshot.hash) {
      this.state.approvals = this.state.approvals.map((entry) =>
        entry.id === approvalId ? { ...entry, status: 'pending', lastErrorCode: 'APPR_SNAPSHOT_EXPIRED' } : entry,
      );
      this.state.snapshots = this.state.snapshots.map((entry) => (entry.id === snapshot.id ? { ...entry, expired: true } : entry));
      this.notify({ type: 'info', titleKey: 'error.APPR_SNAPSHOT_EXPIRED', sourceRef: { kind: 'approval', id: approvalId } });
      this.touch();
      return { ok: false, error: 'APPR_SNAPSHOT_EXPIRED' };
    }

    const fresh = this.approval(approvalId);
    const from = fresh?.status === 'reviewing' ? 'reviewing' : 'pending';
    const decision = approvalMachine.send(from, 'approve', defaultApprovalCtx());
    if (!decision.ok) return { ok: false, error: 'illegal' };
    this.state.approvals = this.state.approvals.map((entry) =>
      entry.id === approvalId ? { ...entry, status: decision.to as Approval['status'], decidedAt: Date.now() } : entry,
    );
    this.record({
      actor: 'you',
      agent: approval.agentId,
      action: 'approval.approve',
      resource: approvalId,
      params: { snapshot: snapshot?.version ?? 1 },
      result: 'success',
      taskId: approval.taskId,
      stepId: approval.stepId,
    });

    const currentTask = this.task(approval.taskId);
    if (currentTask) {
      const before = currentTask.status;
      if (before === 'awaitingApproval') this.applyTaskEvent(currentTask, 'openApproval');
      const updated = this.task(approval.taskId);
      if (updated && (updated.status === 'inApproval' || updated.status === 'awaitingApproval')) {
        this.applyTaskEvent(updated, 'approveStep');
      }
      const stepIndex = updated?.steps.findIndex((entry) => entry.id === approval.stepId) ?? -1;
      if (stepIndex >= 0) {
        // The approved step is executed for real now — it must not be marked done here.
        // Back to pending with a one-shot grant; scheduleNextStep re-checks policy
        // (permission / egress / e-stop) and fails/blocks if something changed since the
        // approval (TOCTOU), otherwise it runs through the connector.
        this.updateStep(approval.taskId, stepIndex, { status: 'pending', approvalGranted: true });
      }
      this.setAgentBusy(approval.agentId, true);
      this.scheduleNextStep(approval.taskId);
    }
    this.touch();
    return { ok: true };
  }

  reject(approvalId: string, reason: string): { ok: boolean; error?: string } {
    const approval = this.approval(approvalId);
    if (!approval) return { ok: false, error: 'missing' };
    if (!reason.trim()) return { ok: false, error: 'reason.required' };
    if (this.state.eStop || approval.status === 'frozen') return { ok: false, error: 'APPR_FROZEN' };
    if (approval.status !== 'pending' && approval.status !== 'reviewing') return { ok: false, error: 'terminal' };

    this.openApprovalDetail(approvalId);
    const current = this.approval(approvalId);
    const decision = approvalMachine.send(current?.status === 'reviewing' ? 'reviewing' : 'pending', 'reject', defaultApprovalCtx());
    if (!decision.ok) return { ok: false, error: 'illegal' };
    this.state.approvals = this.state.approvals.map((entry) =>
      entry.id === approvalId ? { ...entry, status: 'rejected', reason, decidedAt: Date.now() } : entry,
    );
    const task = this.task(approval.taskId);
    if (task) {
      if (task.status === 'awaitingApproval') this.applyTaskEvent(task, 'openApproval');
      const updated = this.task(approval.taskId);
      if (updated) this.applyTaskEvent(updated, 'reject', { cancelReason: reason });
      const after = this.task(approval.taskId);
      if (after?.status === 'compensating') this.beginCompensation(approval.taskId, 'compensate');
      this.afterTaskSettled(approval.taskId);
    }
    this.record({
      actor: 'you',
      agent: approval.agentId,
      action: 'approval.reject',
      resource: approvalId,
      params: { reason },
      result: 'failure',
      taskId: approval.taskId,
      stepId: approval.stepId,
    });
    this.touch();
    return { ok: true };
  }

  batchApprove(ids: string[]): { approved: string[]; blocked: string[] } {
    const blocked: string[] = [];
    const approved: string[] = [];
    for (const id of ids) {
      const approval = this.approval(id);
      // §6.4: batch approval must never include high risk.
      if (!approval || approval.riskLevel === 'high' || approval.reversibility === 'irreversible') {
        blocked.push(id);
        continue;
      }
      const result = this.approve(id);
      if (result.ok) approved.push(id);
      else blocked.push(id);
    }
    return { approved, blocked };
  }

  batchReject(ids: string[], reason: string): { rejected: string[]; blocked: string[] } {
    const rejected: string[] = [];
    const blocked: string[] = [];
    for (const id of ids) {
      // Rejection is the safe direction, so high risk is allowed here (§6.4).
      const result = this.reject(id, reason || 'batch.rejected');
      if (result.ok) rejected.push(id);
      else blocked.push(id);
    }
    return { rejected, blocked };
  }

  /** Test/demo hook: fire the deadline exactly as the scheduler would. */
  expireApproval(approvalId: string): void {
    const approval = this.approval(approvalId);
    if (!approval || (approval.status !== 'pending' && approval.status !== 'reviewing')) return;
    this.state.approvals = this.state.approvals.map((entry) =>
      entry.id === approvalId ? { ...entry, status: 'timedOut', lastErrorCode: 'APPR_TIMEOUT', decidedAt: Date.now() } : entry,
    );
    const task = this.task(approval.taskId);
    if (task) {
      if (task.status === 'awaitingApproval') this.applyTaskEvent(task, 'openApproval');
      const updated = this.task(approval.taskId);
      if (updated && (updated.status === 'awaitingApproval' || updated.status === 'inApproval')) {
        this.applyTaskEvent(updated, 'approvalTimeout');
        const after = this.task(approval.taskId);
        if (after?.status === 'compensating') this.beginCompensation(approval.taskId, 'compensate');
        this.afterTaskSettled(approval.taskId);
      }
    }
    this.record({
      actor: 'system',
      agent: approval.agentId,
      action: 'approval.timeout',
      resource: approvalId,
      params: {},
      result: 'failure',
      taskId: approval.taskId,
      errorCode: 'APPR_TIMEOUT',
    });
    this.notify({ type: 'approval', titleKey: 'error.APPR_TIMEOUT', sourceRef: { kind: 'approval', id: approvalId } });
    this.touch();
  }

  /* ---------------------------------------------------------------- rules */

  createRule(rule: Omit<ApprovalRule, 'id' | 'createdAt' | 'createdBy' | 'auditRef'>): { ok: boolean; error?: string; id?: string } {
    const id = makeId('rule');
    const event = this.record({
      actor: 'you',
      agent: rule.agentId,
      action: 'approvalRule.create',
      resource: id,
      params: { service: rule.service, action: rule.action, paramsPattern: rule.paramsPattern },
      result: 'success',
    });
    const created: ApprovalRule = { ...rule, id, createdAt: Date.now(), createdBy: 'you', auditRef: event.id };
    this.state.approvalRules = [...this.state.approvalRules, created];
    this.touch();
    return { ok: true, id };
  }

  toggleRule(id: string, enabled: boolean): void {
    this.state.approvalRules = this.state.approvalRules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule));
    this.touch();
  }

  deleteRule(id: string): void {
    this.state.approvalRules = this.state.approvalRules.filter((rule) => rule.id !== id);
    this.touch();
  }

  /* --------------------------------------------------------------- agents */

  pauseAgent(agentId: string): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const prePauseState = agent.status === 'onDuty' ? 'onDuty' : agent.status === 'working' ? 'working' : 'standby';
    const event = agent.status === 'onDuty' ? 'estop' : 'pause';
    const result = agentMachine.send(agent.status, event, defaultAgentCtx({ prePauseState }));
    if (!result.ok) return;
    this.state.agents = this.state.agents.map((entry) =>
      entry.id === agentId ? { ...entry, status: result.to as Agent['status'], prePauseState } : entry,
    );
    this.touch();
  }

  resumeAgent(agentId: string): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const result = agentMachine.send(agent.status, 'resume', defaultAgentCtx({ prePauseState: agent.prePauseState }));
    if (!result.ok) return;
    this.state.agents = this.state.agents.map((entry) =>
      entry.id === agentId ? { ...entry, status: result.to as Agent['status'], prePauseState: undefined } : entry,
    );
    this.touch();
  }

  /** Clears an `error` status back to standby (§2.5.3 错误 → 待命). */
  recoverAgent(agentId: string): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const result = agentMachine.send(agent.status, 'recover', defaultAgentCtx());
    if (!result.ok) return;
    this.state.agents = this.state.agents.map((entry) =>
      entry.id === agentId ? { ...entry, status: result.to as Agent['status'] } : entry,
    );
    this.record({ actor: 'you', agent: agentId, action: 'agent.recover', resource: agentId, params: {}, result: 'success' });
    this.touch();
  }

  /** Edit an employee's identity, skills, permissions or schedule. */
  updateAgent(agentId: string, patch: Partial<Pick<Agent, 'name' | 'role' | 'roleKey' | 'persona' | 'skills' | 'permissions' | 'schedule'>>): void {
    this.state.agents = this.state.agents.map((entry) => (entry.id === agentId ? { ...entry, ...patch } : entry));
    this.record({ actor: 'you', agent: agentId, action: 'agent.update', resource: agentId, params: { fields: Object.keys(patch) }, result: 'success' });
    this.touch();
  }

  stopAgent(agentId: string): void {
    // "叫停" is stronger than pause: cancel every active task belonging to it.
    for (const task of this.state.tasks.filter((entry) => entry.agentId === agentId && activeTaskStatuses.includes(entry.status))) {
      this.cancelTask(task.id, 'agent.stopped');
    }
    this.pauseAgent(agentId);
  }

  setAgentEnabled(agentId: string, enabled: boolean): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const event = enabled ? 'enable' : 'disable';
    const result = agentMachine.send(agent.status, event, defaultAgentCtx());
    if (!result.ok) return;
    this.state.agents = this.state.agents.map((entry) => (entry.id === agentId ? { ...entry, status: result.to as Agent['status'] } : entry));
    this.touch();
  }

  hireAgent(input: Pick<Agent, 'name' | 'role' | 'roleKey' | 'persona' | 'skills' | 'permissions' | 'schedule'>): string {
    const id = makeId('agent');
    const agent: Agent = {
      id,
      name: input.name,
      role: input.role,
      roleKey: input.roleKey,
      persona: input.persona,
      skills: input.skills,
      permissions: input.permissions,
      schedule: input.schedule,
      status: 'standby',
      colorHue: Math.floor(Math.random() * 360),
      preset: false,
      completedToday: 0,
      successRate: 0,
    };
    this.state.agents = [...this.state.agents, agent];
    this.record({ actor: 'you', agent: id, action: 'agent.hire', resource: id, params: { name: input.name }, result: 'success' });
    this.touch();
    return id;
  }

  deleteAgent(agentId: string): void {
    this.state.agents = this.state.agents.filter((agent) => agent.id !== agentId);
    this.record({ actor: 'you', agent: agentId, action: 'agent.delete', resource: agentId, params: {}, result: 'success' });
    this.touch();
  }

  /* ---------------------------------------------------------------- flows */

  setFlowStatus(flowId: string, event: string): void {
    const flow = this.state.flows.find((entry) => entry.id === flowId);
    if (!flow) return;
    const result = flowMachine.send(flow.status, event, {});
    if (!result.ok) return;
    const now = Date.now();
    this.state.flows = this.state.flows.map((entry) =>
      entry.id === flowId
        ? {
            ...entry,
            status: result.to as Flow['status'],
            enabled: result.to === 'enabled',
            nextRun: result.to === 'enabled' ? computeNextRun(entry, now) : entry.nextRun,
            autoPauseReason: result.to === 'autoPaused' ? entry.autoPauseReason : undefined,
            // Enabling/resuming starts a fresh retry episode (the old failure streak no
            // longer applies and stale retry timers must not fire behind the user's back).
            ...(result.to === 'enabled' ? { failureStreak: 0, retryAt: undefined, retryAttempt: undefined } : {}),
          }
        : entry,
    );
    this.touch();
  }

  createFlow(flow: Omit<Flow, 'id' | 'status' | 'enabled' | 'failureStreak' | 'runs' | 'permissionSnapshot'> & { permissionSnapshot: string[] }): string {
    const id = makeId('flow');
    const created: Flow = {
      ...flow,
      id,
      status: 'disabled',
      enabled: false,
      failureStreak: 0,
      runs: [],
      nextRun: undefined,
    };
    this.state.flows = [...this.state.flows, created];
    this.record({ actor: 'you', agent: 'user', action: 'flow.create', resource: id, params: { name: flow.name }, result: 'success' });
    this.touch();
    return id;
  }

  deleteFlow(flowId: string): void {
    this.state.flows = this.state.flows.filter((flow) => flow.id !== flowId);
    this.touch();
  }

  /** Live values a condition trigger can read (derived from workspace state only). */
  flowMetricSnapshot(): Record<string, number> {
    return flowMetrics({
      approvals: this.state.approvals,
      tasks: this.state.tasks,
      notifications: this.state.notifications,
      flows: this.state.flows,
    });
  }

  private flowPromptFor(flow: Flow, step: FlowStep): string {
    const intent = step.intentId ? INTENT_BY_ID.get(step.intentId) : undefined;
    const label = intent ? this.t(intent.titleKey) : this.t('intent.generic.title');
    return `${flow.name}: ${label}`;
  }

  /**
   * A flow `connectorAction` enters the same task pipeline as a typed command:
   * policy dry run, approval/confirm gate, audit, replay. Nothing bypasses it.
   */
  private dispatchFlowConnectorAction(flow: Flow, step: FlowStep, now: number): { ok: boolean; taskId: string; errorCode?: string } {
    const connector = step.connector ?? 'local';
    const action = step.action ?? '';
    const params = step.params && typeof step.params === 'object' && !Array.isArray(step.params) ? step.params : {};
    const def = actionDef(action);
    const tool = `${connector}.${action}`;
    const agentId = step.agentId ?? flow.actions.find((entry) => entry.kind === 'dispatchAgent' && entry.agentId)?.agentId ?? this.defaultAgentId();
    const resource = String(params.repo ?? params.path ?? params.query ?? params.target ?? connector);
    const decision = authorize({ agentId, service: connector, action, resource, params, type: def.type }, this.policyFor(agentId));
    const planned: PlannedStep = {
      id: makeId('step'),
      index: 0,
      intentId: 'flowAction',
      titleKey: def.labelKey,
      service: connector,
      action,
      tool,
      params,
      riskLevel: decision.riskLevel,
      reversibility: decision.reversibility,
      describe: describeStep({ service: connector, action, tool, params }, decision.riskLevel, decision.reversibility),
      decision,
    };
    const prompt = `${flow.name}: ${action}`;
    const planId = makeId('plan');
    const blocked = decision.verdict === 'block';
    const plan: Plan = {
      id: planId,
      intentId: 'flowAction',
      titleKey: 'intent.flowAction.title',
      titleText: `${flow.name} · ${action}`,
      prompt,
      steps: [planned],
      riskLevel: decision.riskLevel,
      reversibility: decision.reversibility,
      needsConfirm: !blocked && decision.verdict === 'confirm',
      needsApproval: !blocked && decision.verdict === 'approve',
      blocked: blocked
        ? { stepIndex: 0, errorCode: decision.errorCode ?? 'SEC_REDLINE_BLOCKED', reasonKeys: decision.reasonKeys }
        : null,
      providerId: deterministicProvider.id,
      rationale: `flow:${flow.id}`,
      agentId,
      createdAt: now,
      chosenBy: 'scanner',
    };
    const sessionId = this.state.ui.selectedSessionId ?? this.newSession();
    const taskId = makeId('task');
    const task = this.taskFromPlan(plan, sessionId, taskId, flow.id);
    this.state.tasks = [...this.state.tasks, task];
    this.commitPlan(taskId, { taskId, planId, sessionId, prompt, agentId, flowId: flow.id }, plan);
    return plan.blocked
      ? { ok: false, taskId, errorCode: plan.blocked.errorCode }
      : { ok: true, taskId };
  }

  /**
   * Execute one flow run: validate → dispatch every action in order → record the
   * outcome, apply failure streaks/auto-pause and write one audit event. Actions are
   * real: dispatchAgent materialises a plan/task, notify raises a notification, and
   * connectorAction goes through the ordinary policy/approval pipeline.
   */
  private executeFlow(flow: Flow, reason: FireReason | 'manual', now: number, actor: 'you' | 'system', advanceSchedule: boolean): void {
    const actions: NonNullable<FlowRun['actions']> = [];
    const taskIds: string[] = [];
    let result: FlowRun['result'] = 'success';
    let errorCode: string | undefined;

    if (this.state.eStop) {
      result = 'paused';
      errorCode = 'ESTOP_ACTIVE';
    } else {
      const drift = permissionSnapshotDrift(flow.permissionSnapshot, this.availablePermissions());
      if (drift.length > 0) {
        result = 'failed';
        errorCode = 'FLOW_PERMISSION_REVOKED';
      }
    }

    if (result === 'success') {
      for (const step of flow.actions) {
        const verdict = validateFlowStep(step);
        if (!verdict.ok) {
          result = 'failed';
          errorCode = verdict.errorCode ?? 'FLOW_INVALID_ACTION';
          actions.push({ stepId: step.id, kind: step.kind, status: 'failed', ...(errorCode ? { errorCode } : {}) });
          break;
        }
        if (step.kind === 'dispatchAgent') {
          const agent = step.agentId ? this.agent(step.agentId) : undefined;
          const intentOk = Boolean(step.intentId && INTENT_BY_ID.has(step.intentId));
          if (!agent || agent.status === 'disabled' || agent.status === 'offline' || !intentOk) {
            result = 'failed';
            errorCode = 'FLOW_INVALID_ACTION';
            actions.push({ stepId: step.id, kind: step.kind, status: 'failed', errorCode });
            break;
          }
        }
      }
    }

    if (result === 'success') {
      for (const step of flow.actions) {
        if (step.kind === 'dispatchAgent') {
          const prompt = this.flowPromptFor(flow, step);
          const taskId = this.sendPrompt(prompt, step.agentId, 'task', { intentId: step.intentId, flowId: flow.id });
          if (taskId) {
            taskIds.push(taskId);
            actions.push({ stepId: step.id, kind: step.kind, status: 'done', taskId });
          } else {
            result = 'failed';
            errorCode = 'FLOW_ACTION_FAILED';
            actions.push({ stepId: step.id, kind: step.kind, status: 'failed', errorCode });
            break;
          }
        } else if (step.kind === 'notify') {
          const title = typeof step.params.title === 'string' ? step.params.title.trim().slice(0, 200) : '';
          if (!title) {
            result = 'failed';
            errorCode = 'FLOW_INVALID_ACTION';
            actions.push({ stepId: step.id, kind: step.kind, status: 'failed', errorCode });
            break;
          }
          this.notify({ type: 'info', titleKey: 'notif.flowNotify', params: { flow: flow.name, note: title }, sourceRef: { kind: 'flow', id: flow.id } });
          actions.push({ stepId: step.id, kind: step.kind, status: 'done' });
        } else {
          const dispatched = this.dispatchFlowConnectorAction(flow, step, now);
          if (dispatched.taskId) taskIds.push(dispatched.taskId);
          if (dispatched.ok) {
            actions.push({ stepId: step.id, kind: step.kind, status: 'done', taskId: dispatched.taskId });
          } else {
            result = 'failed';
            errorCode = dispatched.errorCode ?? 'FLOW_ACTION_FAILED';
            actions.push({ stepId: step.id, kind: step.kind, status: 'failed', taskId: dispatched.taskId, errorCode });
            break;
          }
        }
      }
    }

    const outcome = applyRunResult(flow, result === 'success' ? 'success' : 'failed', this.state.eStop);
    if (this.state.eStop) result = 'paused';

    // Retry/backoff: a failed run with attempts left schedules one automatic retry at
    // now + intervalMinutes. Success, e-stop, auto-pause or exhaustion clears the timer.
    const attemptsAllowed = Math.max(0, Math.floor(flow.retryPolicy?.attempts ?? 0));
    const attemptsUsed = flow.retryAttempt ?? 0;
    let retryAt: number | undefined;
    let retryAttempt: number | undefined;
    if (result !== 'success' && !this.state.eStop && outcome.status !== 'autoPaused' && attemptsUsed < attemptsAllowed) {
      const minutes = Math.max(1, Math.min(24 * 60, Math.floor(flow.retryPolicy?.intervalMinutes ?? 5)));
      retryAt = now + minutes * 60_000;
      retryAttempt = attemptsUsed + 1;
    }

    const run: FlowRun = {
      at: now,
      result,
      reason,
      ...(taskIds[0] ? { taskId: taskIds[0] } : {}),
      ...(taskIds.length > 0 ? { taskIds } : {}),
      actions,
      ...(errorCode ? { errorCode } : {}),
      ...(retryAt !== undefined ? { retryAt } : {}),
    };
    this.state.flows = this.state.flows.map((entry) =>
      entry.id === flow.id
        ? {
            ...entry,
            status: outcome.status,
            enabled: outcome.status === 'enabled',
            failureStreak: outcome.failureStreak,
            autoPauseReason: outcome.autoPauseReason,
            lastRun: now,
            nextRun: advanceSchedule && reason === 'schedule' ? computeNextRun(entry, now) : entry.nextRun,
            retryAt,
            retryAttempt,
            runs: [run, ...entry.runs].slice(0, 12),
          }
        : entry,
    );
    if (outcome.pausedNow) {
      this.notify({ type: 'flowPaused', titleKey: 'notif.flowPaused', params: { flow: flow.name }, sourceRef: { kind: 'flow', id: flow.id } });
    }
    this.record({
      actor,
      agent: 'user',
      action: 'flow.run',
      resource: flow.id,
      params: { reason, actions: actions.length, tasks: taskIds.length, ...(errorCode ? { error: errorCode } : {}) },
      result: result === 'success' ? 'success' : result === 'paused' ? 'blocked' : 'failure',
      ...(taskIds[0] ? { taskId: taskIds[0] } : {}),
      ...(errorCode ? { errorCode } : {}),
    });
  }

  /** Run a flow immediately; returns the recorded result (null when it cannot run). */
  runFlowNow(flowId: string): FlowRun['result'] | null {
    const flow = this.state.flows.find((entry) => entry.id === flowId);
    if (!flow || flow.status !== 'enabled') return null;
    this.executeFlow(flow, 'manual', Date.now(), 'you', false);
    const result = this.state.flows.find((entry) => entry.id === flowId)?.runs[0]?.result ?? null;
    this.touch();
    return result;
  }

  /**
   * Duplicate a flow as a disabled draft. The trigger, cloned actions (fresh step ids),
   * permission snapshot and retry policy are copied; run history, failure streak,
   * auto-pause state and scheduled/retry timers are not. The original is untouched.
   */
  duplicateFlow(flowId: string): string | null {
    const source = this.state.flows.find((entry) => entry.id === flowId);
    if (!source) return null;
    return this.createFlow({
      name: `${source.name} (${this.t('flows.copySuffix')})`,
      trigger: { ...source.trigger },
      actions: source.actions.map((action) => ({
        ...action,
        id: makeId('step'),
        params: { ...action.params },
      })),
      permissionInherit: source.permissionInherit,
      permissionSnapshot: [...source.permissionSnapshot],
      retryPolicy: { ...source.retryPolicy },
      ...(source.descriptionKey ? { descriptionKey: source.descriptionKey } : {}),
    });
  }

  /**
   * Edit an existing flow and store it as a disabled draft for review.
   *
   * Returns false without changing anything for an unknown flow or invalid input
   * (empty name, malformed trigger, no actions, malformed actions). Name, trigger,
   * actions and — when provided — the permission snapshot are replaced; actions and
   * their params are cloned. Everything else the user cannot edit here is preserved
   * (run history, lastRun, permissionInherit, retryPolicy, descriptionKey), except
   * the scheduling/failure state: an edited flow must never fire before its new
   * trigger and actions are reviewed, so status, nextRun, retry timers, failure
   * streak and auto-pause state are reset.
   */
  updateFlow(
    flowId: string,
    patch: { name: string; trigger: Flow['trigger']; actions: FlowStep[]; permissionSnapshot?: string[] },
  ): boolean {
    const existing = this.state.flows.find((entry) => entry.id === flowId);
    if (!existing) return false;
    if (!patch || typeof patch !== 'object') return false;

    const name = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (!name) return false;
    const trigger = this.validFlowTrigger(patch.trigger);
    if (!trigger) return false;
    if (!Array.isArray(patch.actions) || patch.actions.length === 0) return false;

    const actions: FlowStep[] = [];
    for (const step of patch.actions) {
      const cloned = this.cloneFlowStep(step);
      if (!cloned) return false;
      actions.push(cloned);
    }

    let permissionSnapshot: string[] | undefined;
    if (patch.permissionSnapshot !== undefined) {
      if (!Array.isArray(patch.permissionSnapshot) || patch.permissionSnapshot.some((entry) => typeof entry !== 'string')) {
        return false;
      }
      permissionSnapshot = [...patch.permissionSnapshot];
    }

    this.state.flows = this.state.flows.map((entry) =>
      entry.id === flowId
        ? {
            ...entry,
            name,
            trigger,
            actions,
            ...(permissionSnapshot !== undefined ? { permissionSnapshot } : {}),
            // Safety/review rule: the edited flow is a disabled draft until the user
            // reviews the new trigger and actions and enables it explicitly.
            status: 'disabled',
            enabled: false,
            nextRun: undefined,
            retryAt: undefined,
            retryAttempt: undefined,
            failureStreak: 0,
            autoPauseReason: undefined,
          }
        : entry,
    );
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'flow.update',
      resource: flowId,
      params: { name, actions: actions.length },
      result: 'success',
    });
    this.touch();
    return true;
  }

  /** Structural validation of an edited trigger; returns a trimmed copy or null. */
  private validFlowTrigger(trigger: unknown): Flow['trigger'] | null {
    if (!trigger || typeof trigger !== 'object') return null;
    const candidate = trigger as { kind?: unknown; cron?: unknown; expression?: unknown; connector?: unknown };
    if (candidate.kind === 'schedule') {
      if (typeof candidate.cron !== 'string') return null;
      const cron = candidate.cron.trim();
      if (!cron || parseCron(cron) === null) return null;
      return { kind: 'schedule', cron };
    }
    if (candidate.kind === 'condition') {
      if (typeof candidate.expression !== 'string') return null;
      const expression = candidate.expression.trim();
      if (!expression) return null;
      if (typeof candidate.connector !== 'string') return null;
      const connectors: readonly string[] = ['github', 'gitea', 'gmail', 'notion', 'qq', 'filesystem', 'local'];
      if (!connectors.includes(candidate.connector)) return null;
      return { kind: 'condition', expression, connector: candidate.connector as ConnectorService };
    }
    return null;
  }

  /**
   * Clone one edited action with fresh params (deep-cloned through JSON so no
   * reference is shared with the caller) and reject malformed shapes using the
   * same structural rules the runtime applies before dispatch.
   */
  private cloneFlowStep(step: unknown): FlowStep | null {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
    const source = step as Partial<FlowStep>;
    if (typeof source.id !== 'string' || !source.id.trim()) return null;
    if (source.kind !== 'dispatchAgent' && source.kind !== 'notify' && source.kind !== 'connectorAction') return null;
    if (source.agentId !== undefined && typeof source.agentId !== 'string') return null;
    if (source.intentId !== undefined && typeof source.intentId !== 'string') return null;
    if (source.connector !== undefined && typeof source.connector !== 'string') return null;
    if (source.action !== undefined && typeof source.action !== 'string') return null;
    if (!source.params || typeof source.params !== 'object' || Array.isArray(source.params)) return null;

    let params: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(JSON.stringify(source.params));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      params = parsed as Record<string, unknown>;
    } catch {
      return null;
    }

    const cloned: FlowStep = {
      id: source.id,
      kind: source.kind,
      ...(source.agentId !== undefined ? { agentId: source.agentId } : {}),
      ...(source.intentId !== undefined ? { intentId: source.intentId } : {}),
      ...(source.connector !== undefined ? { connector: source.connector as ConnectorService } : {}),
      ...(source.action !== undefined ? { action: source.action } : {}),
      params,
    };
    // Same structural validation the runtime applies (unknown connector actions,
    // missing target fields, blank notification titles are rejected here too).
    if (!validateFlowStep(cloned).ok) return null;
    return cloned;
  }

  /** "Repeated work → propose automation": repeated succeeded workflows not yet automated. */
  flowSuggestions(): FlowSuggestion[] {
    return suggestAutomations({ tasks: this.state.tasks, flows: this.state.flows, now: Date.now() });
  }

  /**
   * Create a disabled draft flow from a suggestion (the user reviews and enables it).
   * Returns null for an unknown intent/agent or when the same intent already has a flow.
   */
  createFlowFromSuggestion(suggestion: { intentId: string; agentId: string }): string | null {
    const agent = this.agent(suggestion.agentId);
    const intent = INTENT_BY_ID.get(suggestion.intentId);
    if (!agent || agent.status === 'disabled' || agent.status === 'offline' || !intent) return null;
    if (this.state.flows.some((flow) => flow.actions.some((action) => action.kind === 'dispatchAgent' && action.intentId === intent.id))) return null;
    return this.createFlow({
      name: `${this.t(intent.titleKey)} · ${agent.name}`,
      trigger: { kind: 'schedule', cron: SUGGESTION_DEFAULT_CRON },
      actions: [{ id: makeId('step'), kind: 'dispatchAgent', agentId: agent.id, intentId: intent.id, params: {} }],
      permissionInherit: 'user',
      permissionSnapshot: this.availablePermissions(),
      retryPolicy: { attempts: 2, intervalMinutes: 10 },
    });
  }

  /* --------------------------------------------------------------- skills */

  installSkill(skillId: string): void {
    this.state.skills = this.state.skills.map((skill) => (skill.id === skillId ? { ...skill, installed: true, installs: skill.installs + 1 } : skill));
    this.record({ actor: 'you', agent: 'user', action: 'skill.install', resource: skillId, params: {}, result: 'success' });
    this.touch();
  }

  uninstallSkill(skillId: string): void {
    this.state.skills = this.state.skills.map((skill) => (skill.id === skillId ? { ...skill, installed: false } : skill));
    this.touch();
  }

  updateSkill(skillId: string, version: string): void {
    this.state.skills = this.state.skills.map((skill) =>
      skill.id === skillId
        ? { ...skill, version, previousPermissions: skill.permissions }
        : skill,
    );
    this.record({ actor: 'you', agent: 'user', action: 'skill.update', resource: skillId, params: { version }, result: 'success' });
    this.touch();
  }

  acceptSkillPermissions(skillId: string): void {
    this.state.skills = this.state.skills.map((skill) => (skill.id === skillId ? { ...skill, previousPermissions: undefined } : skill));
    this.touch();
  }

  rollbackSkill(skillId: string, version: string): void {
    this.state.skills = this.state.skills.map((skill) => (skill.id === skillId ? { ...skill, version } : skill));
    this.touch();
  }

  /* ----------------------------------------------------------- credentials */

  connectService(service: ConnectorService, name: string, scope: string[]): void {
    const credential: Credential = {
      id: makeId('cred'),
      service,
      name,
      scope,
      tokenRef: `vault:${service}`,
      expiresAt: Date.now() + 30 * DAY,
      authorizedAgents: this.state.agents.filter((agent) => agent.permissions.some((permission) => permission.startsWith(`${service}.`))).map((agent) => agent.id),
      status: 'active',
      credentialType:
        service === 'gmail' ? 'Gmail API + OAuth 2.0' : service === 'gitea' ? 'Personal access token (self-hosted)' : 'OAuth 2.0 (device flow)',
      baseUrl: service === 'gitea' ? this.state.settings.configuredBases[0] : undefined,
      lastUsedAt: Date.now(),
      rotation: 'auto30d',
      // The wizard's simulated OAuth flow never receives a real token: say so in the data.
      demo: true,
    };
    this.state.credentials = [...this.state.credentials, credential];
    this.state.settings = { ...this.state.settings, egress: { ...this.state.settings.egress, [service]: true } };
    this.state.networkExits = this.state.networkExits.map((exit) => (exit.id === 'exit-connector' ? { ...exit, enabled: true } : exit));
    this.record({ actor: 'you', agent: 'user', action: 'credential.connect', resource: credential.id, params: { service, scope }, result: 'success' });
    this.touch();
  }

  /**
   * Connect GitHub for real: verify the personal access token with `GET /user`, seal it
   * in the keychain, and store only its vault reference. Nothing is connected until the
   * token verifies; the token never enters state, the audit log or an error message.
   */
  async connectWithToken(
    input: { service: 'github' | 'qq' | 'notion' | 'gitea'; name: string; scope: string[]; token: string; baseUrl?: string },
  ): Promise<{ ok: boolean; errorCode?: string; detail?: string; account?: string }> {
    if (input.service !== 'github' && input.service !== 'qq' && input.service !== 'notion' && input.service !== 'gitea') {
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'unsupported-service' };
    }
    const token = typeof input.token === 'string' ? input.token.trim() : '';
    if (!this.transport) return { ok: false, errorCode: 'NET_OFFLINE', detail: 'no-transport' };
    let account = '';
    let extraScopes: string[] = [];
    let credentialType = '';
    let baseUrl = input.baseUrl;
    let sealToken = true;
    if (input.service === 'github') {
      if (!token) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'empty-token' };
      if (!this.secretStore) return { ok: false, errorCode: 'NET_ERROR', detail: 'no-secret-store' };
      const verification = await verifyGitHubToken(this.transport, token, input.baseUrl);
      if (!verification.ok) {
        this.record({
          actor: 'you',
          agent: 'user',
          action: 'credential.connect',
          resource: input.service,
          params: { service: input.service },
          result: 'failure',
          errorCode: verification.errorCode,
        });
        this.touch();
        return { ok: false, errorCode: verification.errorCode, ...(verification.detail ? { detail: verification.detail } : {}) };
      }
      account = verification.login;
      extraScopes = verification.scopes;
      credentialType = 'Personal access token (GitHub)';
    } else if (input.service === 'notion') {
      if (!token) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'empty-token' };
      if (!this.secretStore) return { ok: false, errorCode: 'NET_ERROR', detail: 'no-secret-store' };
      const verification = await verifyNotionToken(this.transport, token, input.baseUrl);
      if (!verification.ok) {
        this.record({
          actor: 'you',
          agent: 'user',
          action: 'credential.connect',
          resource: input.service,
          params: { service: input.service },
          result: 'failure',
          errorCode: verification.errorCode,
        });
        this.touch();
        return { ok: false, errorCode: verification.errorCode, ...(verification.detail ? { detail: verification.detail } : {}) };
      }
      account = verification.name;
      credentialType = 'Notion integration token';
    } else if (input.service === 'gitea') {
      if (!token) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'empty-token' };
      if (!this.secretStore) return { ok: false, errorCode: 'NET_ERROR', detail: 'no-secret-store' };
      if (!input.baseUrl) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'base-url-required' };
      const verdict = validateConfiguredBase(input.baseUrl);
      if (!verdict.ok || !verdict.href) {
        return { ok: false, errorCode: 'SSRF_BLOCKED', detail: verdict.code ?? 'invalid-base-url' };
      }
      baseUrl = verdict.href.replace(/\/+$/, '');
      const verification = await verifyGiteaToken(this.transport, token, baseUrl);
      if (!verification.ok) {
        this.record({
          actor: 'you',
          agent: 'user',
          action: 'credential.connect',
          resource: input.service,
          params: { service: input.service },
          result: 'failure',
          errorCode: verification.errorCode,
        });
        this.touch();
        return { ok: false, errorCode: verification.errorCode, ...(verification.detail ? { detail: verification.detail } : {}) };
      }
      account = verification.login;
      credentialType = 'Personal access token (self-hosted)';
    } else {
      // QQ via a local OneBot 11 gateway: base URL is required, the token is optional.
      if (!input.baseUrl) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'base-url-required' };
      const verdict = validateConfiguredBase(input.baseUrl);
      if (!verdict.ok || !verdict.href) {
        return { ok: false, errorCode: 'SSRF_BLOCKED', detail: verdict.code ?? 'invalid-base-url' };
      }
      baseUrl = verdict.href.replace(/\/+$/, '');
      if (token.length > 512 || /[\s\u0000-\u001f]/.test(token)) {
        return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'malformed-token' };
      }
      const verification = await verifyOneBot(this.transport, baseUrl, token);
      if (!verification.ok) {
        this.record({
          actor: 'you',
          agent: 'user',
          action: 'credential.connect',
          resource: input.service,
          params: { service: input.service },
          result: 'failure',
          errorCode: verification.errorCode,
        });
        this.touch();
        return { ok: false, errorCode: verification.errorCode, ...(verification.detail ? { detail: verification.detail } : {}) };
      }
      account = verification.nickname;
      credentialType = 'OneBot 11 HTTP gateway (QQ)';
      sealToken = token.length > 0;
    }
    if (sealToken && !this.secretStore) return { ok: false, errorCode: 'NET_ERROR', detail: 'no-secret-store' };
    const credentialId = makeId('cred');
    const tokenRef = `vault:connector:${input.service}:${credentialId}`;
    if (sealToken) {
      try {
        await this.secretStore!.put(tokenRef, token);
      } catch {
        return { ok: false, errorCode: 'NET_ERROR', detail: 'seal-failed' };
      }
    }
    const credential: Credential = {
      id: credentialId,
      service: input.service,
      name:
        input.name.trim() ||
        (input.service === 'github'
          ? `GitHub · ${account}`
          : input.service === 'notion'
            ? `Notion · ${account}`
            : input.service === 'gitea'
              ? `Gitea · ${account}`
              : `QQ · ${account}`),
      scope: [...new Set([...input.scope, ...extraScopes])],
      tokenRef,
      expiresAt: Date.now() + 90 * DAY,
      authorizedAgents: this.state.agents
        .filter((agent) => agent.permissions.some((permission) => permission.startsWith(`${input.service}.`)))
        .map((agent) => agent.id),
      status: 'active',
      credentialType,
      ...(baseUrl ? { baseUrl } : {}),
      lastUsedAt: Date.now(),
      rotation: 'manual',
    };
    this.state.credentials = [...this.state.credentials, credential];
    this.state.settings = { ...this.state.settings, egress: { ...this.state.settings.egress, [input.service]: true } };
    this.state.networkExits = this.state.networkExits.map((exit) => (exit.id === 'exit-connector' ? { ...exit, enabled: true } : exit));
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'credential.connect',
      resource: credential.id,
      params: { service: input.service, scope: credential.scope, account },
      result: 'success',
    });
    this.touch();
    return { ok: true, account };
  }

  revokeCredential(id: string): void {
    const credential = this.state.credentials.find((entry) => entry.id === id);
    if (!credential) return;
    this.state.credentials = this.state.credentials.map((entry) => (entry.id === id ? { ...entry, status: 'revoked', scope: [] } : entry));
    // A revoked credential must not leave its token usable: drop the sealed value too.
    if (this.secretStore && credential.tokenRef.startsWith('vault:connector:')) {
      void this.secretStore.forget(credential.tokenRef).catch(() => undefined);
    }
    this.state.settings = { ...this.state.settings, egress: { ...this.state.settings.egress, [credential.service]: false } };
    // Any flow that relied on it must auto-pause (§2.5.5).
    for (const flow of this.state.flows) {
      const drift = permissionSnapshotDrift(flow.permissionSnapshot, this.availablePermissions());
      if (drift.length > 0) {
        this.state.flows = this.state.flows.map((entry) =>
          entry.id === flow.id
            ? { ...entry, status: 'autoPaused', enabled: false, autoPauseReason: 'permissionRevoked' }
            : entry,
        );
        this.notify({ type: 'flowPaused', titleKey: 'error.FLOW_PERMISSION_REVOKED', params: { flow: flow.name }, sourceRef: { kind: 'flow', id: flow.id } });
      }
    }
    this.record({ actor: 'you', agent: 'user', action: 'credential.revoke', resource: id, params: { service: credential.service }, result: 'success' });
    this.touch();
  }

  private availablePermissions(): string[] {
    const active = this.state.credentials.filter((credential) => credential.status === 'active' || credential.status === 'expiring');
    return this.state.agents.flatMap((agent) =>
      agent.permissions.filter((permission) => active.some((credential) => permission.startsWith(`${credential.service}.`))),
    );
  }

  tightenScope(id: string, scope: string[]): void {
    this.state.credentials = this.state.credentials.map((entry) => (entry.id === id ? { ...entry, scope } : entry));
    this.record({ actor: 'you', agent: 'user', action: 'credential.tighten', resource: id, params: { scope }, result: 'success' });
    this.touch();
  }

  /**
   * Rotation schedule lives on the credential itself (§6.10): `manual` means the
   * user rotates, `auto30d`/`auto90d` let the runtime do it and raise a toast on
   * failure. Added by the credentials feature owner — no other page owns it.
   */
  setCredentialRotation(id: string, rotation: Credential['rotation']): void {
    this.state.credentials = this.state.credentials.map((entry) =>
      entry.id === id ? { ...entry, rotation } : entry,
    );
    this.record({ actor: 'you', agent: 'user', action: 'credential.rotation', resource: id, params: { rotation }, result: 'success' });
    this.touch();
  }

  rotateToken(id: string): void {
    this.state.credentials = this.state.credentials.map((entry) =>
      entry.id === id
        ? { ...entry, expiresAt: Date.now() + 30 * DAY, status: 'active', rotationFailed: false, lastUsedAt: Date.now() }
        : entry,
    );
    this.touch();
  }

  /* ------------------------------------------------------------ shortcuts */

  /** Save a reusable prompt shortcut (name unique case-insensitively, prompt unchanged). */
  saveShortcut(
    name: string,
    prompt: string,
  ): { ok: true; shortcut: Shortcut } | { ok: false; error: ShortcutError } {
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanName) return { ok: false, error: 'SHORTCUT_NAME_REQUIRED' };
    if (!cleanPrompt) return { ok: false, error: 'SHORTCUT_PROMPT_REQUIRED' };
    if (cleanName.length > 40 || cleanPrompt.length > 1000) return { ok: false, error: 'SHORTCUT_TOO_LONG' };
    if (this.state.shortcuts.some((entry) => entry.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      return { ok: false, error: 'SHORTCUT_DUPLICATE' };
    }
    const now = Date.now();
    const shortcut: Shortcut = {
      id: makeId('short'),
      name: cleanName,
      prompt: cleanPrompt,
      createdAt: now,
      updatedAt: now,
      runs: 0,
    };
    this.state.shortcuts = [...this.state.shortcuts, shortcut];
    this.record({ actor: 'you', agent: 'user', action: 'shortcut.create', resource: shortcut.id, params: { name: cleanName }, result: 'success' });
    this.touch();
    return { ok: true, shortcut };
  }

  removeShortcut(id: string): boolean {
    const target = this.state.shortcuts.find((entry) => entry.id === id);
    if (!target) return false;
    this.state.shortcuts = this.state.shortcuts.filter((entry) => entry.id !== id);
    this.record({ actor: 'you', agent: 'user', action: 'shortcut.delete', resource: id, params: { name: target.name }, result: 'success' });
    this.touch();
    return true;
  }

  /** Edit a shortcut's name and/or prompt with the same validation as creation. */
  updateShortcut(
    id: string,
    input: { name?: string; prompt?: string },
  ): { ok: true; shortcut: Shortcut } | { ok: false; error: ShortcutError } {
    const existing = this.state.shortcuts.find((entry) => entry.id === id);
    if (!existing) return { ok: false, error: 'SHORTCUT_NOT_FOUND' };
    const cleanName = (input.name ?? existing.name).trim();
    const cleanPrompt = (input.prompt ?? existing.prompt).trim();
    if (!cleanName) return { ok: false, error: 'SHORTCUT_NAME_REQUIRED' };
    if (!cleanPrompt) return { ok: false, error: 'SHORTCUT_PROMPT_REQUIRED' };
    if (cleanName.length > 40 || cleanPrompt.length > 1000) return { ok: false, error: 'SHORTCUT_TOO_LONG' };
    if (this.state.shortcuts.some((entry) => entry.id !== id && entry.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      return { ok: false, error: 'SHORTCUT_DUPLICATE' };
    }
    const updated: Shortcut = {
      ...existing,
      name: cleanName,
      prompt: cleanPrompt,
      updatedAt: Date.now(),
    };
    this.state.shortcuts = this.state.shortcuts.map((entry) => (entry.id === id ? updated : entry));
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'shortcut.update',
      resource: id,
      params: { name: cleanName, promptChanged: cleanPrompt !== existing.prompt },
      result: 'success',
    });
    this.touch();
    return { ok: true, shortcut: updated };
  }

  /** Move a shortcut one position up (-1) or down (+1) in the button order. */
  moveShortcut(id: string, direction: -1 | 1): boolean {
    const index = this.state.shortcuts.findIndex((entry) => entry.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= this.state.shortcuts.length) return false;
    const next = [...this.state.shortcuts];
    const moved = next[index]!;
    next[index] = next[target]!;
    next[target] = moved;
    this.state.shortcuts = next;
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'shortcut.reorder',
      resource: id,
      params: { name: moved.name, position: target + 1 },
      result: 'success',
    });
    this.touch();
    return true;
  }

  /**
   * Run a shortcut: record the use, then send its prompt through the normal pipeline —
   * the route, planner, policy kernel, approvals and audit are exactly what typing the
   * sentence by hand would produce. Placeholders ({编号}) must be supplied in `values`;
   * an unresolved placeholder sends nothing and returns null. Returns the task id when
   * a task was planned.
   */
  runShortcut(id: string, values: Record<string, string> = {}): string | null {
    const shortcut = this.state.shortcuts.find((entry) => entry.id === id);
    if (!shortcut) return null;
    const filled = fillShortcutPrompt(shortcut.prompt, values);
    if (hasUnfilledPlaceholders(filled)) return null;
    const now = Date.now();
    this.state.shortcuts = this.state.shortcuts.map((entry) =>
      entry.id === id ? { ...entry, runs: entry.runs + 1, lastRunAt: now, updatedAt: now } : entry,
    );
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'shortcut.run',
      resource: id,
      params: { name: shortcut.name, promptLength: filled.length, params: Object.keys(values).length },
      result: 'success',
    });
    this.touch();
    return this.sendPrompt(filled);
  }

  private saveShortcutAnswer(name: string, prompt: string) {
    const usageKey = 'chat.shortcut.usage';
    if (!name || !prompt) return { meta: 'notice' as const, content: this.t(usageKey) };
    const result = this.saveShortcut(name, prompt);
    if (!result.ok) {
      const key =
        result.error === 'SHORTCUT_DUPLICATE'
          ? 'chat.shortcut.duplicate'
          : result.error === 'SHORTCUT_TOO_LONG'
            ? 'chat.shortcut.tooLong'
            : usageKey;
      return { meta: 'notice' as const, content: this.t(key, { name: name.trim() }) };
    }
    return {
      meta: 'notice' as const,
      content: this.t('chat.shortcut.saved', { name: result.shortcut.name, prompt: result.shortcut.prompt }),
    };
  }

  /* --------------------------------------------------------------- memory */

  forgetMemory(id: string): void {
    this.state.memories = this.state.memories.filter((memory) => memory.id !== id);
    this.record({ actor: 'you', agent: 'user', action: 'memory.delete', resource: id, params: {}, result: 'success' });
    this.touch();
  }

  refreshMemory(id: string): void {
    this.state.memories = this.state.memories.map((memory) =>
      memory.id === id ? { ...memory, freshness: 1, expired: false, updatedAt: Date.now() } : memory,
    );
    this.touch();
  }

  flagMemory(id: string, flagged: boolean): void {
    this.state.memories = this.state.memories.map((memory) => (memory.id === id ? { ...memory, flaggedPoison: flagged } : memory));
    this.touch();
  }

  editMemory(id: string, content: string): void {
    this.state.memories = this.state.memories.map((memory) => (memory.id === id ? { ...memory, content, updatedAt: Date.now() } : memory));
    this.touch();
  }

  /* --------------------------------------------------------------- e-stop */

  engageEStop(): void {
    this.state.eStop = true;
    const now = Date.now();
    this.state.tasks = this.state.tasks.map((task) => {
      if (!activeTaskStatuses.includes(task.status)) return task;
      const prePauseState =
        task.status === 'awaitingApproval' || task.status === 'inApproval'
          ? 'awaitingApproval'
          : task.status === 'awaitingInput'
            ? 'awaitingInput'
            : task.status === 'executing'
              ? 'executing'
              : 'other';
      const event = task.status === 'executing' ? 'pause' : 'estop';
      const result = taskMachine.send(task.status, event, defaultTaskCtx({ prePauseState }));
      return result.ok ? { ...task, status: result.to as TaskStatus, prePauseState, updatedAt: now } : task;
    });
    this.state.approvals = this.state.approvals.map((approval) => {
      if (approval.status !== 'pending' && approval.status !== 'reviewing') return approval;
      const result = approvalMachine.send(approval.status, 'estop', defaultApprovalCtx());
      return result.ok ? { ...approval, status: result.to as Approval['status'], frozenFromState: approval.status } : approval;
    });
    this.state.agents = this.state.agents.map((agent) => {
      if (agent.status !== 'working' && agent.status !== 'onDuty' && agent.status !== 'standby') return agent;
      const prePauseState = agent.status === 'onDuty' ? 'onDuty' : agent.status === 'working' ? 'working' : 'standby';
      const event = agent.status === 'onDuty' ? 'estop' : 'pause';
      const result = agentMachine.send(agent.status, event, defaultAgentCtx({ prePauseState }));
      return result.ok ? { ...agent, status: result.to as Agent['status'], prePauseState } : agent;
    });
    this.state.flows = this.state.flows.map((flow) => {
      if (flow.status !== 'enabled') return flow;
      const result = flowMachine.send(flow.status, 'estop', {});
      return result.ok ? { ...flow, status: result.to as Flow['status'], enabled: false, autoPauseReason: 'estop' } : flow;
    });
    this.state.runtime.jobs = [];
    this.record({ actor: 'you', agent: 'system', action: 'estop.engage', resource: 'workspace', params: {}, result: 'success' });
    this.notify({ type: 'info', titleKey: 'estop.engaged', read: false });
    this.touch();
  }

  releaseEStop(): void {
    this.state.eStop = false;
    this.state.approvals = this.state.approvals.map((approval) => {
      if (approval.status !== 'frozen') return approval;
      const result = approvalMachine.send('frozen', 'resume', defaultApprovalCtx({ frozenFromState: approval.frozenFromState }));
      return result.ok ? { ...approval, status: result.to as Approval['status'], frozenFromState: undefined } : approval;
    });
    this.state.agents = this.state.agents.map((agent) => {
      if (agent.status !== 'paused') return agent;
      const result = agentMachine.send('paused', 'resume', defaultAgentCtx({ prePauseState: agent.prePauseState }));
      return result.ok ? { ...agent, status: result.to as Agent['status'], prePauseState: undefined } : agent;
    });
    // Flows stay auto-paused by design (§2.5.5): the user must re-enable each one.
    this.record({ actor: 'you', agent: 'system', action: 'estop.release', resource: 'workspace', params: {}, result: 'success' });
    this.notify({ type: 'info', titleKey: 'estop.released' });
    this.touch();
  }

  /* ---------------------------------------------------------- notifications */

  markNotificationRead(id: string, read = true): void {
    this.state.notifications = this.state.notifications.map((notification) => (notification.id === id ? { ...notification, read } : notification));
    this.touch();
  }

  markAllNotificationsRead(): void {
    this.state.notifications = this.state.notifications.map((notification) => ({ ...notification, read: true }));
    this.touch();
  }

  /* --------------------------------------------------------------- search */

  search(query: string): { kind: string; id: string; title: string; subtitle: string; route: string }[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const results: { kind: string; id: string; title: string; subtitle: string; route: string }[] = [];
    const tr = (key: string, params?: Record<string, string | number>): string => this.t(key, params);
    // Search what the user actually sees: seeded display titles, employee roles and skill
    // names are localized in the UI, so matching only the raw English seed strings made
    // Chinese searches return nothing. Both forms are matched, and the localized title is
    // what the result shows. Credentials and secrets stay excluded (§6.16).
    for (const session of this.state.sessions) {
      const title = seedLabel(session.title, tr);
      if (title.toLowerCase().includes(needle) || session.title.toLowerCase().includes(needle)) {
        results.push({ kind: 'session', id: session.id, title, subtitle: this.t('nav.history'), route: `/chat/${session.id}` });
      }
    }
    for (const agent of this.state.agents) {
      const role = agentRoleLabel(agent, tr);
      if (agent.name.toLowerCase().includes(needle) || role.toLowerCase().includes(needle) || agent.role.toLowerCase().includes(needle)) {
        results.push({ kind: 'agent', id: agent.id, title: agent.name, subtitle: role, route: `/workbench/${agent.id}` });
      }
    }
    for (const task of this.state.tasks) {
      const title = seedLabel(task.title, tr);
      if (title.toLowerCase().includes(needle) || task.title.toLowerCase().includes(needle) || task.prompt.toLowerCase().includes(needle)) {
        results.push({ kind: 'task', id: task.id, title, subtitle: this.t(`status.${task.status}` as string), route: `/task/${task.id}` });
      }
    }
    for (const skill of this.state.skills) {
      const name = localizeSkillById(skill.id, this.state.skills, tr);
      if (name.toLowerCase().includes(needle) || skill.name.toLowerCase().includes(needle)) {
        results.push({ kind: 'skill', id: skill.id, title: name, subtitle: skill.developer, route: `/skills/${skill.id}` });
      }
    }
    for (const memory of this.state.memories) {
      if (memory.content.toLowerCase().includes(needle)) {
        results.push({ kind: 'memory', id: memory.id, title: memory.content.slice(0, 80), subtitle: memory.source, route: `/memory/${memory.id}` });
      }
    }
    for (const flow of this.state.flows) {
      const name = seedLabel(flow.name, tr);
      if (name.toLowerCase().includes(needle) || flow.name.toLowerCase().includes(needle)) {
        results.push({ kind: 'flow', id: flow.id, title: name, subtitle: this.t(`flowStatus.${flow.status}`), route: `/flows/${flow.id}` });
      }
    }
    // Credentials and secrets are intentionally excluded (§6.16).
    return results.slice(0, 40);
  }

  /* ---------------------------------------------------------------- clock */

  /** Advances jobs, approvals and flows. Called once per second by the shell. */
  tick(now = Date.now()): void {
    let dirty = false;
    const dueJobs = this.state.runtime.jobs.filter((job) => job.dueAt <= now);
    if (dueJobs.length > 0) {
      this.state.runtime.jobs = this.state.runtime.jobs.filter((job) => job.dueAt > now);
      for (const job of dueJobs) {
        if (job.kind === 'plan') {
          const pending = (this.state.runtime.pending ?? []).find((entry) => entry.taskId === job.taskId);
          if (pending) {
            this.state.runtime.pending = (this.state.runtime.pending ?? []).filter((entry) => entry.taskId !== job.taskId);
            if (this.modelPort.available()) {
              // A configured provider is consulted asynchronously; until it answers (or
              // fails) the deterministic planner is simply not called. Failure degrades
              // to the fallback instead of blocking the chat.
              void this.materialiseWithModel(pending);
            } else {
              this.materialisePlan(pending);
            }
          }
        } else if (job.kind === 'step' && typeof job.stepIndex === 'number') {
          this.runStep(job.taskId, job.stepIndex);
        } else if (job.kind === 'rollback') {
          this.settleCompensation(job.taskId, 'rollback');
        } else if (job.kind === 'compensate') {
          this.settleCompensation(job.taskId, 'compensate');
        }
        dirty = true;
      }
    }

    const plan = planTick({ approvals: this.state.approvals, tasks: this.state.tasks, now });
    for (const approval of plan.reminders) {
      this.state.approvals = this.state.approvals.map((entry) =>
        entry.id === approval.id ? { ...entry, remindedAt: now } : entry,
      );
      this.notify({ type: 'approval', titleKey: 'notif.approval', sourceRef: { kind: 'approval', id: approval.id } });
      dirty = true;
    }
    for (const approval of plan.expiries) {
      this.expireApproval(approval.id);
      dirty = true;
    }
    for (const task of plan.taskTimeouts) {
      if (taskMachine.can(task.status, 'timeout', defaultTaskCtx())) {
        this.applyTaskEvent(task, 'timeout');
        dirty = true;
      }
    }

    for (const flow of [...this.state.flows]) {
      const reason = shouldFire(flow, now, this.flowMetricSnapshot());
      if (!reason) continue;
      if (reason === 'condition' && now - (flow.lastRun ?? 0) < 30 * 60 * 1000) continue;
      this.executeFlow(flow, reason, now, 'system', reason === 'schedule');
      dirty = true;
    }

    if (dirty) {
      this.bumpOnly();
      if (Date.now() - this.lastPersistAt > OmniStore.PERSIST_INTERVAL_MS) this.schedulePersist();
    }
    this.state.runtime.lastTick = now;
  }

  private runStep(taskId: string, stepIndex: number): void {
    const task = this.task(taskId);
    if (!task || task.status !== 'executing') return;
    const step = task.steps.find((entry) => entry.index === stepIndex);
    if (!step) return;
    // Local WeChat draft steps: copy the text to the clipboard, then open WeChat for the
    // user to pick the contact and press send themselves (WeChat has no open desktop API,
    // so Omni never sends automatically).
    if (step.service === 'local' && step.action === 'wechat.draft') {
      void this.runWechatDraft(taskId, step);
      return;
    }
    if (step.service === 'local' && step.action === 'wechat.open') {
      void this.runWechatOpen(taskId, step);
      return;
    }
    // A registered adapter means the step talks to a real service; everything else
    // stays on the deterministic simulator so the offline build is unchanged.
    if (this.connectors.has(step.service) && this.transport) {
      void this.runStepWithConnector(taskId, step);
      return;
    }
    this.settleStep(taskId, stepIndex, { ok: true });
  }

  /** Step 1 of a WeChat draft: copy the text to the clipboard (no send). */
  private async runWechatDraft(taskId: string, step: Step): Promise<void> {
    const target = typeof step.input.target === 'string' ? step.input.target : '';
    const message = typeof step.input.message === 'string' ? step.input.message : '';
    let copied = false;
    try {
      copied = Boolean(await this.shellCommands.writeClipboard?.(message));
    } catch {
      copied = false;
    }
    this.settleStep(taskId, step.index, { ok: copied, data: { target, message, copied, sent: false } });
  }

  /** Step 2: open WeChat and tell the user exactly what to do (never auto-sends). */
  private async runWechatOpen(taskId: string, step: Step): Promise<void> {
    const task = this.task(taskId);
    if (!task) return;
    const draftStep = task.steps.find((entry) => entry.action === 'wechat.draft');
    const draftData = (draftStep?.output as { data?: { copied?: boolean; target?: string } } | undefined)?.data;
    const copied = Boolean(draftData?.copied);
    const target = String(step.input.target ?? draftData?.target ?? '');
    let opened = false;
    try {
      opened = Boolean(await this.shellCommands.openApp?.('wechat'));
    } catch {
      opened = false;
    }
    this.settleStep(taskId, step.index, { ok: true, data: { opened, copied, target, sent: false } });
    const sessionId = this.task(taskId)?.sessionId;
    if (!sessionId) return;
    const key = !copied ? 'chat.wechatDraft.unavailable' : opened ? 'chat.wechatDraft.ready' : 'chat.wechatDraft.copiedNoApp';
    this.state.messages = [
      ...this.state.messages,
      {
        id: makeId('msg'),
        sessionId,
        role: 'assistant',
        meta: 'notice',
        content: this.t(key, { target }),
        attachments: [],
        createdAt: Date.now(),
      },
    ];
    this.touch();
  }

  /**
   * Execute one step through a real connector. The policy decision was already made
   * before the step was scheduled; this only performs the call and classifies the
   * answer, so a connector can never widen its own authority.
   */
  private async runStepWithConnector(taskId: string, step: Step): Promise<void> {
    const task = this.task(taskId);
    if (!task) return;
    // Prefer a credential whose token actually resolves: a seeded demo credential with
    // no secret must never shadow the real connection the user just made.
    const candidates = this.state.credentials
      .filter((entry) => entry.service === step.service && (entry.status === 'active' || entry.status === 'expiring'))
      .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
    let credential: Credential | undefined = candidates[0];
    if (this.readSecret) {
      for (const candidate of candidates) {
        const secret = await this.readSecret(candidate.tokenRef).catch(() => null);
        if (secret) {
          credential = candidate;
          break;
        }
      }
    }
    const adapter = this.connectors.resolve(step.service);
    let result: ConnectorResult | undefined;
    // Local image/file: bytes live only in the in-memory registry. Inject them into
    // THIS connector call only — never into step.input, snapshots, audit or localStorage.
    const localMeta = step.input.localAttachment as LocalAttachmentMeta | undefined;
    let executionParams: Record<string, unknown> = step.input;
    let localAttachmentId: string | undefined;
    if (localMeta && typeof localMeta === 'object' && typeof localMeta.id === 'string') {
      const payload = this.localAttachments.get(localMeta.id);
      if (!payload) {
        result = {
          ok: false,
          errorCode: 'CONN_ATTACHMENT_UNAVAILABLE',
          summary: { action: step.action, reason: 'attachment-unavailable' },
        };
      } else {
        localAttachmentId = payload.id;
        executionParams =
          payload.kind === 'image'
            ? { ...step.input, imageBase64: payload.base64, imageMime: payload.mime }
            : { ...step.input, fileBase64: payload.base64, fileMime: payload.mime, fileName: payload.name };
      }
    }
    if (!result) {
      try {
        result = await adapter.execute(
          {
            service: step.service,
            action: step.action,
            resource: String(step.input.repo ?? step.input.path ?? step.input.query ?? step.input.target ?? step.service),
            params: executionParams,
          },
          {
            ...(credential ? { tokenRef: credential.tokenRef } : {}),
            ...(credential?.baseUrl ? { baseUrl: credential.baseUrl } : {}),
            transport: this.transport as HttpTransport,
            ...(this.readSecret ? { readSecret: this.readSecret } : {}),
          },
        );
      } catch (error) {
        result = { ok: false, errorCode: 'NET_ERROR', summary: { message: String((error as Error).message ?? error).slice(0, 120) } };
      }
    }
    // One-shot bytes: free them after the send attempt whether it succeeded or failed.
    if (localAttachmentId && result) this.localAttachments.drop(localAttachmentId);

    if (result.ok) {
      if (credential && credential.tokenRef.startsWith('vault:connector:')) {
        this.state.credentials = this.state.credentials.map((entry) =>
          entry.id === credential!.id ? { ...entry, lastUsedAt: Date.now() } : entry,
        );
      }
      this.settleStep(taskId, step.index, { ok: true, data: result.data });
      return;
    }

    // Demo credentials (seeds / simulated connections) still fall back to the simulator
    // with an audit note so the offline demo keeps working. A REAL connection whose
    // token is missing/revoked must NOT silently "succeed" as a simulation — it fails
    // the step honestly (this also closes the window between approval and execution).
    const hasRealConnection = this.state.credentials.some(
      (entry) =>
        entry.service === step.service &&
        !entry.demo &&
        (entry.status === 'active' || entry.status === 'expiring'),
    );
    if (result.errorCode === 'CONN_NOT_CONNECTED' && !hasRealConnection) {
      this.record({
        actor: 'system',
        agent: task.agentId,
        action: 'connector.simulatedFallback',
        resource: step.service,
        params: { action: step.action, reason: 'CONN_NOT_CONNECTED' },
        result: 'success',
        taskId,
        stepId: step.id,
      });
      // Demo credentials fall back to the offline simulator. The step output is marked
      // `simulated: true` so the transcript never presents it as real data. (Re-calling
      // the adapter here used to fail again with CONN_NOT_CONNECTED and turned every
      // demo-credential step into a failure once real adapters were registered.)
      this.settleStep(taskId, step.index, {
        ok: true,
        data: {
          simulated: true,
          action: step.action,
          resource: String(step.input.repo ?? step.input.path ?? step.service),
        },
      });
      return;
    }

    const code = result.errorCode ?? 'CONN_BAD_RESPONSE';
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: step.action,
      resource: String(step.input.repo ?? step.input.path ?? step.service),
      params: step.input,
      result: 'failure',
      taskId,
      stepId: step.id,
      errorCode: code,
    });
    this.updateStep(taskId, step.index, { status: 'failed', errorCode: code, finishedAt: Date.now() });
    const current = this.task(taskId);
    if (current) this.applyTaskEvent(current, 'fail');
    this.notify({
      type: 'taskFailed',
      titleKey: `error.${code}`,
      params: { task: this.task(taskId)?.title ?? taskId },
      sourceRef: { kind: 'task', id: taskId },
    });
    this.afterTaskSettled(taskId);
  }

  /** Shared tail of a successful step: output, side-effect flags, audit, next step. */
  private settleStep(taskId: string, stepIndex: number, outcome: { ok: boolean; data?: unknown }): void {
    this.completeStep(taskId, stepIndex, false, outcome.data);
    const updated = this.task(taskId);
    if (!updated) return;
    if (updated.steps.every((entry) => entry.status === 'done')) {
      this.finishTask(taskId, 'succeeded');
    } else {
      this.scheduleNextStep(taskId);
    }
  }

  private completeStep(taskId: string, stepIndex: number, approved: boolean, data?: unknown): void {
    const task = this.task(taskId);
    const step = task?.steps.find((entry) => entry.index === stepIndex);
    if (!task || !step) return;
    const def = actionDef(step.action);
    this.updateStep(taskId, stepIndex, {
      status: 'done',
      finishedAt: Date.now(),
      output: data !== undefined ? { ok: true, approved, data } : { ok: true, approved, count: Number(step.input.count ?? 1) },
    });
    const risky = def.type !== 'read';
    if (risky) {
      const patch: Partial<Task> = {};
      if (step.reversibility === 'reversible') patch.hasReversibleSideEffects = true;
      else patch.hasCompensableSideEffects = true;
      this.updateTask(taskId, patch);
    }
    this.record({
      actor: 'you',
      agent: task.agentId,
      action: step.action,
      resource: String(step.input.repo ?? step.input.path ?? step.input.query ?? step.service),
      params: step.input,
      result: 'success',
      taskId,
      stepId: step.id,
    });
  }

  private settleCompensation(taskId: string, kind: 'rollback' | 'compensate'): void {
    const task = this.task(taskId);
    if (!task) return;
    const irreversible = task.steps.some((step) => step.status === 'done' && step.reversibility === 'irreversible');
    if (irreversible) {
      this.applyTaskEvent(task, kind === 'rollback' ? 'rollbackFail' : 'compensateFail');
      const after = this.task(taskId);
      if (after) this.applyTaskEvent(after, 'toManual');
      this.record({
        actor: 'system',
        agent: task.agentId,
        action: kind === 'rollback' ? 'rollback.failed' : 'compensate.failed',
        resource: taskId,
        params: {},
        result: 'failure',
        taskId,
        errorCode: 'ROLLBACK_FAILED',
      });
    } else {
      this.applyTaskEvent(task, kind === 'rollback' ? 'rollbackDone' : 'compensateDone');
      this.record({
        actor: 'system',
        agent: task.agentId,
        action: kind === 'rollback' ? 'rollback.done' : 'compensate.done',
        resource: taskId,
        params: {},
        result: 'success',
        taskId,
      });
    }
    this.afterTaskSettled(taskId);
  }

  /* --------------------------------------------------------------- profile */

  updateProfile(patch: Partial<Pick<User, 'displayName' | 'avatar' | 'title' | 'email'>>): void {
    this.state.user = { ...this.state.user, ...patch };
    this.record({ actor: 'you', agent: 'user', action: 'profile.update', resource: 'user', params: { fields: Object.keys(patch) }, result: 'success' });
    this.touch();
  }

  /* ---------------------------------------------------------------- models */

  setModelLoaded(modelId: string, loaded: boolean): void {
    const target = this.state.models.find((model) => model.id === modelId);
    if (!target) return;
    // Only one model is resident at a time; loading a new one evicts the old one.
    this.state.models = this.state.models.map((model) =>
      model.id === modelId ? { ...model, loaded } : { ...model, loaded: loaded ? false : model.loaded },
    );
    this.record({ actor: 'you', agent: 'user', action: loaded ? 'model.load' : 'model.unload', resource: modelId, params: { tier: target.tier }, result: 'success' });
    this.touch();
  }

  /**
   * Offline import. Without verification the model is unverified by definition and the
   * UI must say so (§7.12); a real file verification (from the desktop trust check)
   * records its true state instead.
   */
  importModel(
    model: Omit<Model, 'verified' | 'loaded' | 'source'>,
    verification: { verified?: Model['verified']; source?: string } = {},
  ): void {
    const verified = verification.verified ?? 'unverified';
    this.state.models = [
      ...this.state.models,
      { ...model, source: verification.source ?? 'offline import', verified, loaded: false },
    ];
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'model.import',
      resource: model.id,
      params: { hash: model.hash, verified },
      result: verified === 'signature_failed' ? 'blocked' : 'success',
    });
    this.touch();
  }

  /**
   * Record the outcome of a real file verification (SHA-256 + optional signature).
   * Updates the stored hash/size and trust status; a failed signature can never load.
   */
  applyModelVerification(
    modelId: string,
    result: { verified: Model['verified']; sha256?: string; sizeBytes?: number; sizeText?: string },
  ): void {
    const target = this.state.models.find((model) => model.id === modelId);
    if (!target) return;
    this.state.models = this.state.models.map((model) =>
      model.id === modelId
        ? {
            ...model,
            verified: result.verified,
            ...(result.sha256 ? { hash: `sha256:${result.sha256}` } : {}),
            ...(result.sizeText ? { size: result.sizeText } : {}),
            ...(result.verified === 'signature_failed' ? { loaded: false } : {}),
          }
        : model,
    );
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'model.verify',
      resource: modelId,
      params: { verified: result.verified, sha256: result.sha256 ?? null },
      result: result.verified === 'signature_failed' ? 'failure' : 'success',
    });
    this.touch();
  }

  /**
   * Record a real downloaded model file. The location/hash/size come from the download
   * itself; trust is `hash_verified` only when the user's expected SHA-256 matched, and
   * `loaded` is reset until the signature is checked again.
   */
  applyModelDownload(
    modelId: string,
    result: { path: string; sha256: string; sizeText?: string; hashVerified?: boolean },
  ): void {
    const target = this.state.models.find((model) => model.id === modelId);
    if (!target) return;
    const verified: Model['verified'] = result.hashVerified ? 'hash_verified' : 'unverified';
    this.state.models = this.state.models.map((model) =>
      model.id === modelId
        ? {
            ...model,
            location: result.path,
            hash: `sha256:${result.sha256}`,
            verified,
            loaded: false,
            ...(result.sizeText ? { size: result.sizeText } : {}),
          }
        : model,
    );
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'model.download',
      resource: modelId,
      params: { sha256: result.sha256, hashVerified: Boolean(result.hashVerified) },
      result: 'success',
    });
    this.touch();
  }

  /** Remove a model entry from the list (the file on disk is not touched). */
  removeModel(modelId: string): void {
    const target = this.state.models.find((model) => model.id === modelId);
    if (!target) return;
    this.state.models = this.state.models.filter((model) => model.id !== modelId);
    this.record({ actor: 'you', agent: 'user', action: 'model.remove', resource: modelId, params: { name: target.name }, result: 'success' });
    this.touch();
  }

  /* --------------------------------------------------------------- backup */

  /**
   * Create a real encrypted backup: the workspace snapshot is sealed with a key derived
   * from the user's passphrase and the sealed blob is kept on the backup record itself.
   */
  async createBackup(
    passphrase: string,
  ): Promise<{ ok: true; backup: Backup } | { ok: false; error: BackupErrorCode }> {
    try {
      const snapshot = buildBackupSnapshot(this.state);
      const { blob, sizeBytes } = await sealBackup(snapshot, passphrase);
      const backup: Backup = {
        id: makeId('backup'),
        createdAt: Date.now(),
        encrypted: true,
        scope: 'workspace + settings + memory',
        location: `${this.state.settings.backup.location}/${new Date().toISOString().slice(0, 10)}.omni`,
        restoreKeyRef: makeId('key'),
        sizeBytes,
        blob,
      };
      this.state.backups = [backup, ...this.state.backups];
      this.record({
        actor: 'you',
        agent: 'user',
        action: 'backup.create',
        resource: backup.id,
        params: { sizeBytes, sessions: snapshot.sessions.length, tasks: snapshot.tasks.length },
        result: 'success',
      });
      this.touch();
      return { ok: true, backup };
    } catch (error) {
      return { ok: false, error: error instanceof BackupError ? error.code : 'BACKUP_CRYPTO_UNAVAILABLE' };
    }
  }

  /**
   * Restore a workspace from an encrypted backup. The passphrase must decrypt the blob;
   * the snapshot's audit chain must verify; then workspace collections are replaced (the
   * current backup list, window state, diagnostics and e-stop are kept) and a
   * `backup.restore` event is chained onto the restored audit trail.
   */
  async restoreBackup(
    backupId: string,
    passphrase: string,
  ): Promise<
    | { ok: true; restored: { sessions: number; tasks: number } }
    | { ok: false; error: BackupErrorCode | 'BACKUP_NOT_FOUND' | 'BACKUP_NOT_RESTORABLE' | 'BACKUP_AUDIT_INVALID' }
  > {
    const backup = this.state.backups.find((entry) => entry.id === backupId);
    if (!backup) return { ok: false, error: 'BACKUP_NOT_FOUND' };
    if (!backup.blob) return { ok: false, error: 'BACKUP_NOT_RESTORABLE' };
    let snapshot;
    try {
      snapshot = await openBackup(backup.blob, passphrase, SCHEMA_VERSION);
    } catch (error) {
      return { ok: false, error: error instanceof BackupError ? error.code : 'BACKUP_BAD_PASSPHRASE' };
    }
    if (!verifyAuditChain(snapshot.audit).ok) return { ok: false, error: 'BACKUP_AUDIT_INVALID' };
    const now = Date.now();
    const restoredSessionIds = new Set(snapshot.sessions.map((session) => session.id));
    const currentUi = this.state.ui;
    const selectedSessionId =
      currentUi.selectedSessionId && restoredSessionIds.has(currentUi.selectedSessionId)
        ? currentUi.selectedSessionId
        : (snapshot.sessions[0]?.id ?? null);
    this.state = {
      ...this.state,
      ...snapshot,
      schemaVersion: SCHEMA_VERSION,
      ui: {
        ...currentUi,
        route: 'chat',
        params: {},
        chatPanel: null,
        commandOpen: false,
        notificationsOpen: false,
        trayOpen: false,
        quitPromptOpen: false,
        inspectorOpen: false,
        onboardingOpen: false,
        selectedSessionId,
        selectedTaskId: null,
        selectedApprovalId: null,
      },
      runtime: { jobs: [], pending: [], quit: false, lastTick: now, bootNote: 'restored', storageWarning: false },
      auditVerdict: verifyAuditChain(snapshot.audit),
    };
    this.record({
      actor: 'you',
      agent: 'user',
      action: 'backup.restore',
      resource: backupId,
      params: { sessions: snapshot.sessions.length, tasks: snapshot.tasks.length },
      result: 'success',
    });
    this.touch();
    return { ok: true, restored: { sessions: snapshot.sessions.length, tasks: snapshot.tasks.length } };
  }

  createDiagnosticPackage(): DiagnosticPackage {
    const pkg: DiagnosticPackage = {
      id: makeId('diag'),
      createdAt: Date.now(),
      scope: ['logs', 'settings (masked)', 'versions', 'audit root'],
      masked: true,
      exportPath: `~/Omni/diagnostics/${Date.now()}.zip`,
    };
    this.state.diagnostics = [pkg, ...this.state.diagnostics];
    this.touch();
    return pkg;
  }

  /* ------------------------------------------------------------- lifecycle */

  /**
   * Close the onboarding overlay. `settings.onboarded` was already written when the flow
   * mounted (see `App`), so this only closes the session flag — which is what makes the
   * flow unkillable: no matter where the process dies, the next launch goes straight in.
   */
  dismissOnboarding(): void {
    this.setSettings({ onboarded: true });
    this.setUi({ onboardingOpen: false });
  }

  /** "Watch the intro again" from Settings. */
  replayOnboarding(): void {
    this.setSettings({ onboarded: false });
    this.setUi({ onboardingOpen: true });
  }

  resetWorkspace(): void {
    this.storage?.removeItem(STORAGE_KEY);
    this.state = createInitialState();
    this.touch();
  }

  reloadAuditVerdict(): void {
    this.state.auditVerdict = verifyAuditChain(this.state.audit);
    this.touch();
  }

  /** Test-only: corrupt one record to prove the chain detects tampering. */
  tamperAudit(seq: number): void {
    this.state.audit = this.state.audit.map((event) => (event.seq === seq ? { ...event, resource: `${event.resource} (edited)` } : event));
    this.state.auditVerdict = verifyAuditChain(this.state.audit);
    this.touch();
  }
}

