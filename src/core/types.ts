/**
 * Omni domain model — the 22 entities defined by §8.1.
 *
 * Deliberate deviation (documented in docs/DECISIONS.md): every entity carries
 * `schemaVersion`-free plain JSON shapes so the whole workspace can be persisted
 * atomically and migrated; identifiers are strings so import/export is lossless.
 */

/* ------------------------------------------------------------------ statuses */

/** §2.5.2 — task lifecycle. Ids are English; the spec's Chinese labels map via stateAliases. */
export type TaskStatus =
  | 'queued'
  | 'planning'
  /** Planner asked the user a clarifying question; the task waits for the answer. */
  | 'awaitingInput'
  | 'awaitingConfirm'
  | 'awaitingApproval'
  | 'inApproval'
  | 'executing'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'timedOut'
  | 'rollingBack'
  | 'rolledBack'
  | 'rollbackFailed'
  | 'compensating'
  | 'compensated'
  | 'compensationFailed'
  | 'manual'
  | 'cancelled';

/** §2.5.3 */
export type AgentStatus = 'standby' | 'working' | 'onDuty' | 'paused' | 'error' | 'disabled' | 'offline';

/** §2.5.4 */
export type ApprovalStatus = 'pending' | 'reviewing' | 'approved' | 'rejected' | 'timedOut' | 'redline' | 'frozen';

/** §2.5.5 */
export type FlowStatus = 'disabled' | 'enabled' | 'paused' | 'autoPaused';

export type RiskLevel = 'low' | 'medium' | 'high';
export type Reversibility = 'reversible' | 'compensable' | 'irreversible';

/** §8.1 prePauseState enum */
export type TaskPrePauseState = 'executing' | 'awaitingApproval' | 'awaitingInput' | 'other';

/* ------------------------------------------------------------------ entities */

export interface Session {
  id: string;
  title: string;
  source: 'main' | 'mini';
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  draft: string;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Present once parsed; always treated as untrusted data (§7.2). */
  textPreview?: string;
}

/**
 * Metadata for a locally attached image/file queued for a connector send (QQ local
 * image / file). Bytes stay in the in-memory registry; only this metadata is stored in
 * plans, approvals, audit and localStorage.
 */
export interface LocalAttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'file';
  /** SHA-256 of the bytes, so a re-attached file after a restart must be the same file. */
  sha256?: string;
}

/**
 * An action attached to an assistant reply. The renderer turns it into a chip or a card
 * button; the *kind* decides where it may execute:
 *   command  — safe UI operation (switch theme, stop/retry a named task, open search)
 *   panel    — open an in-conversation drawer (settings section, task detail, approvals,
 *              credentials); never for approval decisions — see the approval cards
 *   route    — navigate the full app to a page (the fallback when a drawer is a poor fit)
 *   external — open an https URL in the system browser
 *   send     — submit `text` with a forced route ('answer' or 'task'), used to resolve
 *              an ambiguous sentence with one click
 */
export interface ChatAction {
  id: string;
  kind: 'command' | 'panel' | 'route' | 'external' | 'send';
  labelKey: string;
  text?: string;
  force?: 'task' | 'answer';
  params?: Record<string, string | number>;
}

export interface Message {
  id: string;
  /** Rendered differently from a task reply: chat answers, not work. */
  meta?: 'greeting' | 'capabilities' | 'identity' | 'time' | 'date' | 'help' | 'status' | 'notice' | 'briefing' | 'digest';
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: Attachment[];
  createdAt: number;
  /** Assistant messages that produced a plan reference it here. */
  planId?: string;
  /** Marks streamed text that was frozen by "stop generating". */
  stopped?: boolean;
  /** In-conversation actions offered under this reply. */
  actions?: ChatAction[];
  /** Approval cards shown inline: decisions here always need an explicit click. */
  approvalIds?: string[];
  /** Task cards shown inline (status answers). */
  taskIds?: string[];
}

export interface Step {
  id: string;
  taskId: string;
  index: number;
  intentId: string;
  titleKey: string;
  type: 'read' | 'write' | 'execute' | 'send';
  tool: string;
  service: ConnectorService;
  action: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'awaitingApproval';
  riskLevel: RiskLevel;
  reversibility: Reversibility;
  approvalSnapshotId?: string;
  /**
   * Set when the user approved this step: the next scheduler pass may run it despite
   * the (stateless) policy verdict still asking for approval. Cleared as soon as the
   * step starts, and on retry, so an approval can never be reused for a later run.
   */
  approvalGranted?: boolean;
  startedAt?: number;
  finishedAt?: number;
  errorCode?: string;
}

/** Audit-friendly record of a step's dry-run payload (§8.3). */
export interface ApprovalSnapshot {
  id: string;
  taskId: string;
  stepId: string;
  dryRunParams: Record<string, unknown>;
  hash: string;
  /** "approval token version" shown in the approval list (§6.4). */
  version: number;
  createdAt: number;
  expired: boolean;
}

export interface Task {
  id: string;
  sessionId: string;
  agentId: string;
  title: string;
  prompt: string;
  status: TaskStatus;
  riskLevel: RiskLevel;
  reversibility: Reversibility;
  steps: Step[];
  createdAt: number;
  updatedAt: number;
  timeoutAt: number;
  handoffChain: string[];
  cancelReason?: string;
  rollbackReason?: string;
  compensatedBy?: string;
  prePauseState?: TaskPrePauseState;
  /** True once any executed step produced a side effect that a rollback can undo. */
  hasReversibleSideEffects: boolean;
  /** True once any executed step produced a side effect needing compensation. */
  hasCompensableSideEffects: boolean;
  intentId: string;
  planId: string;
  /** Set when this task was dispatched by an automation flow. */
  flowId?: string;
  /** Local attachment metadata carried across a clarification round-trip. */
  localAttachment?: LocalAttachmentMeta;
  /**
   * Open clarification questions. Present while the task is `awaitingInput`; answered
   * questions are written to the transcript and the audit log, then cleared.
   */
  questions?: TaskQuestion[];
}

export interface TaskQuestion {
  id: string;
  text: string;
  options?: string[];
}

export interface Approval {
  id: string;
  taskId: string;
  stepId: string;
  agentId: string;
  riskLevel: RiskLevel;
  reversibility: Reversibility;
  status: ApprovalStatus;
  deadlineAt: number;
  remindedAt?: number;
  reason?: string;
  snapshotId: string;
  frozenFromState?: 'pending' | 'reviewing';
  createdAt: number;
  decidedAt?: number;
  /** Error code that produced the last state change, e.g. APPR_SNAPSHOT_EXPIRED. */
  lastErrorCode?: string;
  /**
   * Reserved for Post-V1 multi-approver routing (§13.2). In V1 there is exactly one
   * approver (the owner), so this stays undefined and every approval is "mine".
   */
  assigneeId?: string;
}

export interface ParamPatternEntry {
  key: string;
  /** Exact-match allowlist — never a regex (§8.1). */
  allowed: string[];
}

export interface ApprovalRule {
  id: string;
  agentId: string;
  service: ConnectorService;
  action: string;
  paramsPattern: ParamPatternEntry[];
  expiresAt: number;
  enabled: boolean;
  createdBy: string;
  auditRef: string;
  createdAt: number;
}

export interface Agent {
  id: string;
  name: string;
  role: string;
  roleKey: string;
  persona: string;
  skills: string[];
  permissions: string[];
  schedule: string;
  status: AgentStatus;
  prePauseState?: 'standby' | 'working' | 'onDuty';
  colorHue: number;
  preset: boolean;
  /** Small counters used by cards and the workbench. */
  completedToday: number;
  successRate: number;
}

export interface Skill {
  id: string;
  name: string;
  version: string;
  developer: string;
  description: string;
  descriptionKey?: string;
  permissions: string[];
  signature: 'signed' | 'unsigned';
  source: 'bundled' | 'local' | 'privateRepo';
  scanResult: 'clean' | 'warnings' | 'blocked';
  installed: boolean;
  installs: number;
  rating: number;
  category: string;
  versions: { version: string; date: string; note: string }[];
  /** Permissions the *previous* version had, to force re-consent on update (§7.4). */
  previousPermissions?: string[];
}

export type ConnectorService = 'github' | 'gitea' | 'gmail' | 'notion' | 'qq' | 'filesystem' | 'local';

export interface Credential {
  id: string;
  service: ConnectorService;
  name: string;
  scope: string[];
  tokenRef: string;
  /** Ciphertext handle only — plaintext never reaches this record (§7.x). */
  expiresAt: number;
  authorizedAgents: string[];
  status: 'active' | 'expiring' | 'expired' | 'revoked';
  credentialType: string;
  baseUrl?: string;
  lastUsedAt?: number;
  rotation: 'manual' | 'auto30d' | 'auto90d';
  rotationFailed?: boolean;
  /**
   * True for a connection that only exists as a demo (the wizard's simulated OAuth
   * flow, or the seeded credentials). A real token connection never sets this; the
   * UI shows a "demo" badge so a simulated connection is never mistaken for a real one.
   */
  demo?: boolean;
}

export type MemoryType = 'working' | 'episodic' | 'semantic' | 'procedural';

export interface Memory {
  id: string;
  type: MemoryType;
  content: string;
  source: string;
  trustLevel: 'trusted' | 'unknown' | 'untrusted';
  freshness: number;
  confidence: number;
  citations: number;
  privacyZone: 'personal' | 'work' | 'shared';
  tags: string[];
  flaggedPoison?: boolean;
  createdAt: number;
  updatedAt: number;
  expired?: boolean;
}

export interface AuditEvent {
  id: string;
  seq: number;
  prevHash: string;
  hash: string;
  actor: string;
  agent: string;
  action: string;
  resource: string;
  paramsMasked: Record<string, unknown>;
  result: 'success' | 'failure' | 'blocked' | 'pending';
  ts: number;
  taskId?: string;
  stepId?: string;
  /** Error code when result !== success (§8.4). */
  errorCode?: string;
}

export interface SettingRecord {
  scope: 'app' | 'workspace';
  key: string;
  value: unknown;
}

export type NotificationType =
  | 'approval'
  | 'redline'
  | 'taskDone'
  | 'taskFailed'
  | 'tokenExpiring'
  | 'update'
  | 'flowPaused'
  | 'memoryPoison'
  | 'info';

export interface Notification {
  id: string;
  type: NotificationType;
  titleKey: string;
  bodyKey?: string;
  params?: Record<string, string | number>;
  read: boolean;
  sourceRef?: { kind: 'task' | 'approval' | 'flow' | 'credential' | 'memory' | 'none'; id?: string };
  createdAt: number;
}

export interface FlowStep {
  id: string;
  kind: 'dispatchAgent' | 'notify' | 'connectorAction';
  agentId?: string;
  intentId?: string;
  connector?: ConnectorService;
  action?: string;
  params: Record<string, unknown>;
}

export interface FlowRunAction {
  stepId: string;
  kind: FlowStep['kind'];
  status: 'done' | 'failed' | 'skipped';
  taskId?: string;
  errorCode?: string;
}

export interface FlowRun {
  at: number;
  result: 'success' | 'failed' | 'paused';
  /** Set when the run produced exactly one task (kept for older readers). */
  taskId?: string;
  /** Every task dispatched during this run. */
  taskIds?: string[];
  /** schedule | condition | manual | retry */
  reason?: 'schedule' | 'condition' | 'manual' | 'retry';
  actions?: FlowRunAction[];
  errorCode?: string;
  /** Set when this failed run scheduled another automatic attempt. */
  retryAt?: number;
}

export interface Flow {
  id: string;
  name: string;
  trigger:
    | { kind: 'schedule'; cron: string }
    | { kind: 'condition'; expression: string; connector: ConnectorService };
  actions: FlowStep[];
  permissionInherit: string;
  permissionSnapshot: string[];
  status: FlowStatus;
  enabled: boolean;
  lastRun?: number;
  nextRun?: number;
  /** When the next automatic retry is due (failed run with attempts left). */
  retryAt?: number;
  /** Retries already scheduled for the current failure episode (0-based count). */
  retryAttempt?: number;
  failureStreak: number;
  autoPauseReason?: 'failureStreak' | 'permissionRevoked' | 'estop';
  retryPolicy: { attempts: number; intervalMinutes: number };
  runs: FlowRun[];
  descriptionKey?: string;
}

export interface Backup {
  id: string;
  createdAt: number;
  encrypted: boolean;
  scope: string;
  location: string;
  restoreKeyRef: string;
  sizeBytes: number;
  /**
   * Sealed snapshot (AES-256-GCM, PBKDF2 from the backup passphrase), serialised as
   * JSON. Absent on demo/legacy entries that have no restorable data.
   */
  blob?: string;
}

export type ShortcutError =
  | 'SHORTCUT_NAME_REQUIRED'
  | 'SHORTCUT_PROMPT_REQUIRED'
  | 'SHORTCUT_TOO_LONG'
  | 'SHORTCUT_DUPLICATE'
  | 'SHORTCUT_NOT_FOUND';

export interface Shortcut {
  id: string;
  name: string;
  /** The prompt to send when the shortcut is clicked (full piping/policy applies). */
  prompt: string;
  createdAt: number;
  updatedAt: number;
  runs: number;
  lastRunAt?: number;
}

export interface Model {
  id: string;
  name: string;
  size: string;
  quantization: string;
  source: string;
  hash: string;
  verified: 'unverified' | 'hash_verified' | 'signature_verified' | 'signature_failed';
  location: string;
  loaded: boolean;
  /** Capability tier drives the "tiny model" honesty banner (§1.2). */
  tier: 'tiny' | 'standard' | 'large';
  contextTokens: number;
}

export interface NetworkExit {
  id: string;
  nameKey: string;
  defaultOn: boolean;
  enabled: boolean;
  scope: string;
  authorization: 'perUse' | 'once' | 'n/a';
  /** Which settings page hosts the switch, for the privacy overview. */
  settingPath: string;
}

export interface SearchIndexEntry {
  entityType: 'session' | 'agent' | 'task' | 'skill' | 'memory' | 'setting' | 'flow';
  entityId: string;
  tokens: string[];
  updatedAt: number;
}

export interface DiagnosticPackage {
  id: string;
  createdAt: number;
  scope: string[];
  masked: boolean;
  exportPath: string;
}

export interface AuditIntegrity {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  computedAt: number;
}

export interface ToastModel {
  id: string;
  messageKey: string;
  params?: Record<string, string | number>;
  tone?: 'neutral' | 'success' | 'danger' | 'warn';
}

export interface User {
  id: string;
  displayName: string;
  avatar: string;
  title: string;
  email: string;
  /**
   * Reserved for §13.2 Post-V1 multi-profile / multi-tenant. Adding the field now
   * costs nothing; adding it later costs a migration of every persisted workspace.
   * V1 always leaves it undefined (single user, no organisation).
   */
  orgId?: string;
}

/**
 * §8.1 entity 21 — Post-V1, modelled now so the data dictionary stays complete and
 * a future migration has a stable shape to grow into.
 */
export interface Org {
  id: string;
  name: string;
  members: { userId: string; role: 'owner' | 'admin' | 'member' | 'readOnly' }[];
  roles: { id: string; label: string; permissions: string[] }[];
  quotas: { seatLimit: number; monthlyCloudUsd: number };
}

/* -------------------------------------------------------------- settings */

export interface AppSettings {
  locale: 'en' | 'zh';
  theme: 'light' | 'dark' | 'system';
  accent: string;
  fontScale: number;
  startupPage: string;
  /** Reopen the page the user left on. Off → always open `startupPage`. */
  rememberLastRoute: boolean;
  sessionRetentionDays: number;
  hotkey: string;
  hotkeyRiskAccepted: boolean;
  miniClickOutsideHides: boolean;
  launchAtLogin: boolean;
  alwaysShowMainOnStart: boolean;
  hotkeyHideWhenFocused: boolean;
  approvalTimeoutMs: number;
  notifications: { enabled: boolean; dnd: boolean; quietFrom: string; quietTo: string };
  /** §7.5 per-connector network exit switch. */
  egress: Record<ConnectorService, boolean>;
  /** §7.8 perception switches — all default off. */
  perception: {
    screen: boolean;
    clipboard: boolean;
    calendar: boolean;
    files: boolean;
    screenshotReplay: boolean;
    voice: boolean;
  };
  cloudFallback: { enabled: boolean; monthlyCapUsd: number };
  updateChannel: 'manual' | 'auto' | 'beta';
  diagnostics: {
    logLevel: 'info' | 'debug' | 'warn';
    telemetry: boolean;
    showStateInspector: boolean;
    timeAcceleration: number;
  };
  allowedRoots: string[];
  configuredBases: string[];
  vaultMode: 'device' | 'passphrase';
  backup: { autoEnabled: boolean; intervalDays: number; location: string };
  proxy: { enabled: boolean; url: string };
  /**
   * How much of the product is on screen. `standard` is the main path (talk, approve,
   * see the result); `pro` adds the fleet-management surfaces. It only filters navigation
   * in this step — no onboarding writes it yet, and no data depends on it.
   */
  appMode: 'standard' | 'pro';
  experimental: { visualControl: boolean; eventTriggers: boolean; showUpcoming: boolean };
  onboarded: boolean;
}

/* -------------------------------------------------------------- routing */

export type RouteId =
  | 'chat'
  | 'history'
  | 'tasks'
  | 'task'
  | 'approvals'
  | 'agents'
  | 'workbench'
  | 'flows'
  | 'observability'
  | 'memory'
  | 'skills'
  | 'credentials'
  | 'settings'
  | 'search'
  | 'help'
  | 'backups'
  | 'developer'
  | 'org';
