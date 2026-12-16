/**
 * "Repeated work → propose automation" — turns repeated successful work into a
 * reviewable draft-flow suggestion.
 *
 * Conservative by design: only well-known periodic workflow intents qualify, only
 * succeeded human-started tasks within the window count, and an intent that already
 * has any flow (even a disabled draft) is never suggested again. Suggestions are
 * proposals only — nothing is created or enabled until the user asks for a draft.
 */
import type { Flow, Task } from '../types';

/** Workflows whose repetition is a good automation candidate (read/periodic work). */
export const AUTOMATABLE_INTENT_IDS: readonly string[] = [
  'triageInbox',
  'reviewPr',
  'triageIssues',
  'weeklyReport',
  'syncNotion',
  'backupWorkspace',
  'cleanupFiles',
  'research',
];

export const DEFAULT_SUGGESTION_THRESHOLD = 3;
export const DEFAULT_SUGGESTION_WINDOW_DAYS = 30;

export interface FlowSuggestion {
  id: string;
  intentId: string;
  agentId: string;
  /** Succeeded, human-started tasks for this intent + agent inside the window. */
  count: number;
  lastRunAt: number;
  taskIds: string[];
}

export interface SuggestAutomationsInput {
  tasks: readonly Task[];
  flows: readonly Flow[];
  /** Injectable clock (ms). */
  now?: number;
  threshold?: number;
  windowDays?: number;
  automatable?: readonly string[];
}

function coversIntent(flow: Flow, intentId: string): boolean {
  return flow.actions.some((action) => action.kind === 'dispatchAgent' && action.intentId === intentId);
}

export function suggestAutomations(input: SuggestAutomationsInput): FlowSuggestion[] {
  const now = input.now ?? Date.now();
  const threshold = Math.max(2, Math.floor(input.threshold ?? DEFAULT_SUGGESTION_THRESHOLD));
  const windowDays = Math.max(1, Math.floor(input.windowDays ?? DEFAULT_SUGGESTION_WINDOW_DAYS));
  const automatable = new Set(input.automatable ?? AUTOMATABLE_INTENT_IDS);
  const since = now - windowDays * 24 * 60 * 60 * 1000;

  // Any flow already covering an intent (enabled, paused, or disabled draft) silences it.
  const coveredIntents = new Set<string>();
  for (const flow of input.flows) {
    for (const action of flow.actions) {
      if (action.kind === 'dispatchAgent' && action.intentId) coveredIntents.add(action.intentId);
    }
    // A connector action authored by the user does not silence workflow suggestions.
  }

  const groups = new Map<string, { intentId: string; agentId: string; taskIds: string[]; lastRunAt: number }>();
  for (const task of input.tasks) {
    if (task.status !== 'succeeded') continue;
    if (task.flowId) continue; // automation-generated work is not "repeated manual work"
    if (!task.intentId || !automatable.has(task.intentId)) continue;
    if (coveredIntents.has(task.intentId)) continue;
    if (task.updatedAt < since || task.updatedAt > now + 60_000) continue;
    if (!task.agentId) continue;
    const key = `${task.intentId}::${task.agentId}`;
    const existing = groups.get(key);
    if (existing) {
      existing.taskIds.push(task.id);
      existing.lastRunAt = Math.max(existing.lastRunAt, task.updatedAt);
    } else {
      groups.set(key, { intentId: task.intentId, agentId: task.agentId, taskIds: [task.id], lastRunAt: task.updatedAt });
    }
  }

  return [...groups.values()]
    .filter((group) => group.taskIds.length >= threshold)
    .map((group) => ({
      id: `${group.intentId}:${group.agentId}`,
      intentId: group.intentId,
      agentId: group.agentId,
      count: group.taskIds.length,
      lastRunAt: group.lastRunAt,
      taskIds: group.taskIds.slice(0, 20),
    }))
    .sort((a, b) => b.count - a.count || b.lastRunAt - a.lastRunAt || a.intentId.localeCompare(b.intentId) || a.agentId.localeCompare(b.agentId));
}

/** Default cron used for a draft flow created from a suggestion (weekdays 09:00). */
export const SUGGESTION_DEFAULT_CRON = '0 9 * * 1-5';
