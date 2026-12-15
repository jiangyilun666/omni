/**
 * Pure derivations for the employee surfaces.
 *
 * Everything the cards, the list and the workbench display is computed from the
 * store snapshot here, so the two pages cannot drift apart in how they count
 * skills, permissions, steps or relevance.
 */
import type { Agent, AgentStatus, Credential, Memory, Skill, Step, Task, TaskStatus } from '../../core/types';
import { agentStatusTone } from '../../core/machines/agent';
import { activeTaskStatuses } from '../../core/machines/task';
import { INTENTS } from '../../core/engine/intents';
import { permissionGranted } from '../../core/policy/risk';
import type { BadgeTone, DotTone } from '../../design/ui';
import { localizeSkillById } from '../skills/builtin';

/* -------------------------------------------------------------- filtering */

export type AgentStatusFilter = 'all' | AgentStatus;

/** Order matches the lifecycle in §2.5.3, with "all" first. */
export const AGENT_FILTERS: readonly AgentStatusFilter[] = [
  'all',
  'standby',
  'working',
  'onDuty',
  'paused',
  'error',
  'disabled',
  'offline',
];

export function filterAgents(agents: Agent[], filter: AgentStatusFilter): Agent[] {
  return filter === 'all' ? agents : agents.filter((agent) => agent.status === filter);
}

/** `agentStatusTone` is the domain's single mapping — never re-derive it here. */
export function statusTone(status: AgentStatus): DotTone {
  return agentStatusTone[status];
}

/**
 * States that must read as de-emphasised but still legible: paused keeps its
 * full contrast in the copy, disabled/offline drop to the muted surface.
 */
export function agentCardState(agent: Agent): 'normal' | 'paused' | 'disabled' | 'error' {
  if (agent.status === 'paused') return 'paused';
  if (agent.status === 'disabled' || agent.status === 'offline') return 'disabled';
  if (agent.status === 'error') return 'error';
  return 'normal';
}

/* ----------------------------------------------------------------- skills */

/** Skills referenced by an agent may have been uninstalled; never crash on that. */
export function skillFor(skillId: string, skills: Skill[]): Skill | undefined {
  return skills.find((skill) => skill.id === skillId);
}

function humaniseId(id: string): string {
  const base = id.replace(/^skill-/, '').replace(/[-_]+/g, ' ').trim();
  if (!base) return id;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function skillLabel(skillId: string, skills: Skill[]): string {
  return skillFor(skillId, skills)?.name ?? humaniseId(skillId);
}

export function permissionsOfSkills(skillIds: string[], skills: Skill[]): string[] {
  const set = new Set<string>();
  for (const skillId of skillIds) {
    for (const permission of skillFor(skillId, skills)?.permissions ?? []) set.add(permission);
  }
  return [...set].sort();
}

/* ------------------------------------------------------------ permissions */

/**
 * The smallest capability an employee needs to function at all: writing its own
 * local memory. No network, no shell, no filesystem — that is why it is the one
 * permission the hire wizard cannot remove.
 */
export const BASELINE_PERMISSIONS: readonly string[] = ['local.memory.write'];

export function withBaseline(permissions: string[]): string[] {
  const set = new Set([...BASELINE_PERMISSIONS, ...permissions]);
  return [...set].sort();
}

export function permissionParts(permission: string): { service: string; action: string } {
  const index = permission.indexOf('.');
  if (index < 0) return { service: permission, action: '' };
  return { service: permission.slice(0, index), action: permission.slice(index + 1) };
}

const SERVICE_LABELS: Record<string, string> = {
  github: 'GitHub',
  gitea: 'Gitea',
  gmail: 'Gmail',
  notion: 'Notion',
  filesystem: 'Filesystem',
  local: 'Local',
};

export function serviceLabel(service: string): string {
  return SERVICE_LABELS[service] ?? service;
}

/**
 * Human label for a granted permission — the raw `github.pr.review` is developer
 * output, so the UI shows "GitHub · Review PRs". The translations live next to the
 * feature as `perm.<service>.<action>` and mirror `ACTION_CATALOG` in
 * `src/core/policy/risk.ts`; an action the catalogue grows later degrades to the
 * raw action id instead of leaking the key.
 */
export function actionLabel(permission: string, translate: (key: string) => string): string {
  const { service, action } = permissionParts(permission);
  const key = `perm.${permission}`;
  const label = translate(key);
  if (label !== key) return label;
  return action || service;
}

export interface PermissionGroup {
  service: string;
  label: string;
  items: string[];
}

/** Grouped by service, services and actions both alphabetical for stable UI. */
export function groupPermissions(permissions: string[]): PermissionGroup[] {
  const map = new Map<string, string[]>();
  for (const permission of permissions) {
    const { service } = permissionParts(permission);
    const bucket = map.get(service);
    if (bucket) bucket.push(permission);
    else map.set(service, [permission]);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([service, items]) => ({ service, label: serviceLabel(service), items: [...items].sort() }));
}

/* ------------------------------------------------------------------ tasks */

export function isActiveTask(task: Task): boolean {
  return activeTaskStatuses.includes(task.status);
}

/** Newest first — the order both the list and the right-hand card want. */
export function tasksForAgent(tasks: Task[], agentId: string): Task[] {
  return tasks.filter((task) => task.agentId === agentId).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Oldest first, which is the order a conversation reads in. */
export function threadTasks(tasks: Task[], agentId: string): Task[] {
  return tasks.filter((task) => task.agentId === agentId).sort((a, b) => a.createdAt - b.createdAt);
}

export function activeTaskFor(tasks: Task[], agentId: string): Task | undefined {
  return tasks
    .filter((task) => task.agentId === agentId && isActiveTask(task))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

export function currentStep(task: Task): Step | undefined {
  return (
    task.steps.find((step) => step.status === 'running') ??
    task.steps.find((step) => step.status === 'pending' || step.status === 'awaitingApproval') ??
    task.steps[task.steps.length - 1]
  );
}

export function stepProgress(task: Task): number {
  if (task.steps.length === 0) return 0;
  const done = task.steps.filter((step) => step.status === 'done').length;
  return Math.round((done / task.steps.length) * 100);
}

/** Mean plan length across this employee's tasks; `null` until one exists. */
export function averageSteps(tasks: Task[]): number | null {
  const planned = tasks.filter((task) => task.steps.length > 0);
  if (planned.length === 0) return null;
  const total = planned.reduce((sum, task) => sum + task.steps.length, 0);
  return Math.round((total / planned.length) * 10) / 10;
}

/** §5 contract: task status → badge tone, never colour-only (badge carries text). */
export function taskStatusTone(status: TaskStatus): BadgeTone {
  switch (status) {
    case 'succeeded':
    case 'rolledBack':
    case 'compensated':
      return 'success';
    case 'failed':
    case 'timedOut':
    case 'rollbackFailed':
    case 'compensationFailed':
    case 'manual':
      return 'danger';
    case 'awaitingApproval':
    case 'inApproval':
    case 'awaitingConfirm':
    case 'paused':
      return 'warn';
    case 'executing':
      return 'accent';
    default:
      return 'neutral';
  }
}

/* ----------------------------------------------------------------- memory */

/**
 * Tokens a skill contributes to matching: its own name words, its category and
 * the services it touches. Memory tags are domain words ("release", "gmail",
 * "sprint"), so those three sources are what actually overlap in practice.
 */
export function skillTags(skillIds: string[], skills: Skill[]): string[] {
  const tags = new Set<string>();
  for (const skillId of skillIds) {
    for (const word of skillId.replace(/^skill-/, '').split(/[-_]+/)) {
      if (word.length > 2) tags.add(word.toLowerCase());
    }
    const skill = skillFor(skillId, skills);
    if (!skill) continue;
    tags.add(skill.category.toLowerCase());
    for (const word of skill.name.toLowerCase().split(/[^a-z0-9]+/)) {
      if (word.length > 3) tags.add(word);
    }
    for (const permission of skill.permissions) {
      const { service } = permissionParts(permission);
      tags.add(service.toLowerCase());
    }
  }
  return [...tags];
}

/**
 * §6.6 — the four memories most relevant to one employee. Tag overlap with the
 * employee's skills is the mandatory signal (no overlap, no card entry); a
 * memory this employee wrote itself only breaks ties, because its tags are
 * often generic.
 */
export function memoryForAgent(agent: Agent, skills: Skill[], memories: Memory[], limit = 4): Memory[] {
  const tags = new Set(skillTags(agent.skills, skills));
  const name = agent.name.toLowerCase();
  return memories
    .filter((memory) => !memory.expired)
    .map((memory) => {
      const overlap = memory.tags.filter((tag) => tags.has(tag.toLowerCase())).length;
      const author = memory.source.toLowerCase().includes(name) ? 1 : 0;
      return { memory, overlap, score: overlap * 2 + author };
    })
    .filter((entry) => entry.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || b.score - a.score || b.memory.updatedAt - a.memory.updatedAt)
    .slice(0, limit)
    .map((entry) => entry.memory);
}

/* --------------------------------------------------------------- schedule */

/** Stored in the agent record as data, so it stays locale-independent. */
const DAY_CODES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** `Mon, Wed–Fri 09:00–18:00` — compact but unambiguous. */
export function formatSchedule(days: number[], start: string, end: string): string {
  const sorted = [...new Set(days)].filter((day) => day >= 0 && day < DAY_CODES.length).sort((a, b) => a - b);
  const times = `${start || '09:00'}–${end || '18:00'}`;
  if (sorted.length === 0) return times;
  const codes = sorted.map((day) => DAY_CODES[day] ?? '');
  if (sorted.length === 1) return `${codes[0]} ${times}`;
  const contiguous = sorted.every((day, index) => index === 0 || day === (sorted[index - 1] ?? -2) + 1);
  if (contiguous) return `${codes[0]}–${codes[codes.length - 1]} ${times}`;
  return `${codes.join(', ')} ${times}`;
}

export function readableSchedule(schedule: string): string {
  return schedule.trim() || '—';
}

/* ----------------------------------------------------------- capabilities */

/**
 * Order in which services are listed in the capability overview: remote
 * connectors first, device capabilities last — the same split the policy kernel
 * uses when it decides what is reachable.
 */
const SERVICE_ORDER = ['github', 'gitea', 'gmail', 'notion', 'qq', 'filesystem', 'local'];

function serviceRank(service: string): number {
  const index = SERVICE_ORDER.indexOf(service);
  return index < 0 ? SERVICE_ORDER.length : index;
}

/**
 * Which services count as connected, mirroring `OmniStore.policyFor`:
 * credentials that are active or expiring, plus the two device-local services
 * that never need a credential. A permission on a service outside this set is
 * denied with CONN_NOT_CONNECTED by the policy kernel, so the overview can say
 * so without guessing.
 */
export function connectedServices(credentials: Credential[]): Set<string> {
  const connected = new Set<string>(['local', 'filesystem']);
  for (const credential of credentials) {
    if (credential.status === 'active' || credential.status === 'expiring') connected.add(credential.service);
  }
  return connected;
}

export interface CapabilityAction {
  permission: string;
  service: string;
  action: string;
}

export interface CapabilitySkill {
  id: string;
  name: string;
}

export interface CapabilityConnector {
  service: string;
  label: string;
  connected: boolean;
}

export interface CapabilityAbility {
  /** Intent id from the planner catalogue, e.g. `reviewPr`. */
  id: string;
  /** Translation key of the intent title (`intent.reviewPr.title`). */
  titleKey: string;
  /** False when one of the services its steps need is not connected — the
   *  policy kernel would refuse those steps with CONN_NOT_CONNECTED. */
  connected: boolean;
}

export interface EmployeeCapabilities {
  /** End-to-end flows the grants fully cover: every step of the intent's plan
   *  is allowed by `agent.permissions`. This is what "Can:" lists. */
  abilities: CapabilityAbility[];
  /** Every `service.action` grant in `agent.permissions`, grouped by service. */
  actions: CapabilityAction[];
  /** The tools the employee was hired with (`agent.skills`). */
  skills: CapabilitySkill[];
  /** Services the granted actions live on, flagged with whether a credential covers them. */
  connectors: CapabilityConnector[];
}

/**
 * Issue 9 — "what this employee can do", derived only from its real configuration:
 *   - abilities ← planner intents whose every plan step is covered by
 *                 `agent.permissions` (the same grants the policy kernel checks),
 *                 so "Can: review open pull requests" is a claim the data backs
 *   - actions   ← `agent.permissions`, one humanised chip per grant
 *   - tools     ← `agent.skills`
 *   - connectors ← the services those grants touch, with their live connection state
 * Role and persona are prose and are shown as such; nothing here is inferred
 * from them, so the overview can never advertise a capability the employee
 * does not actually hold.
 */
export function capabilitiesFor(
  agent: Agent,
  skills: Skill[],
  credentials: Credential[],
  translate?: (key: string) => string,
): EmployeeCapabilities {
  const connected = connectedServices(credentials);
  const serviceLabelFor = (service: string): string => {
    if (translate) {
      const key = `service.${service}`;
      const localized = translate(key);
      if (localized !== key) return localized;
    }
    return serviceLabel(service);
  };
  const seen = new Set<string>();
  const actions: CapabilityAction[] = [];
  for (const permission of agent.permissions) {
    if (seen.has(permission)) continue;
    seen.add(permission);
    actions.push({ permission, ...permissionParts(permission) });
  }
  actions.sort(
    (a, b) =>
      serviceRank(a.service) - serviceRank(b.service) ||
      a.service.localeCompare(b.service) ||
      a.permission.localeCompare(b.permission),
  );

  const connectors: CapabilityConnector[] = [];
  for (const entry of actions) {
    if (connectors.some((connector) => connector.service === entry.service)) continue;
    connectors.push({
      service: entry.service,
      label: serviceLabelFor(entry.service),
      connected: connected.has(entry.service),
    });
  }

  // `generic` is the planner's catch-all ("general task"), not a capability:
  // every employee with the baseline grant would match it.
  const abilities: CapabilityAbility[] = [];
  for (const intent of INTENTS) {
    if (intent.id === 'generic' || intent.steps.length === 0) continue;
    const covered = intent.steps.every((step) => permissionGranted(agent.permissions, step.service, step.action));
    if (!covered) continue;
    const services = new Set(intent.steps.map((step) => step.service as string));
    abilities.push({
      id: intent.id,
      titleKey: intent.titleKey,
      connected: [...services].every((service) => connected.has(service)),
    });
  }

  return {
    abilities,
    actions,
    skills: agent.skills.map((id) => ({ id, name: translate ? localizeSkillById(id, skills, translate) : skillLabel(id, skills) })),
    connectors,
  };
}
