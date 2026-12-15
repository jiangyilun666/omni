/**
 * Behavioural tests for the store — the layer where the state machines, the
 * policy kernel and the audit log meet. These are the scenarios the acceptance
 * checklist (§14.2) describes from the user's side.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, STORAGE_KEY } from '../src/core/store/store';
import { OmniStore } from '../src/core/store/store';
import { verifyAuditChain } from '../src/core/security/audit';
import { hasReachableEntry } from '../src/core/machines/window';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const HOUR = 60 * 60 * 1000;

describe('workspace bootstrap', () => {
  it('starts in the main window with a valid audit chain and seeded work', () => {
    const store = makeStore();
    expect(store.state.window.state).toBe('mainShown');
    expect(store.state.auditVerdict.ok).toBe(true);
    expect(store.state.agents.length).toBeGreaterThanOrEqual(6);
    expect(store.state.tasks.length).toBeGreaterThan(0);
    expect(store.state.approvals.filter((approval) => approval.status === 'pending').length).toBe(1);
  });

  it('exposes a masked audit log only', () => {
    const store = makeStore();
    const serialized = JSON.stringify(store.state.audit);
    expect(serialized).not.toContain('ghp_placeholder_should_be_masked');
  });
});

describe('window state machine in the store', () => {
  let store: OmniStore;
  beforeEach(() => {
    store = makeStore();
  });

  it('minimising is native and does not change the window state (RFC-004)', () => {
    expect(store.state.window.state).toBe('mainShown');
    store.minimizeMain();
    expect(store.state.window.state).toBe('mainShown');
  });

  it('close hides to the tray, open brings it back', () => {
    store.closeMain();
    expect(store.state.window.state).toBe('mainHidden');
    store.openMain();
    expect(store.state.window.state).toBe('mainShown');
  });

  it('closing the window is refused with no tray entry (§2.6)', () => {
    store.setTrayAvailable(false);
    store.closeMain();
    expect(store.state.window.state).toBe('mainShown');
    expect(hasReachableEntry(store.state.window.state, store.state.window.ctx)).toBe(true);
  });

  it('a hidden window comes back when the tray disappears', () => {
    store.closeMain();
    expect(store.state.window.state).toBe('mainHidden');
    store.setTrayAvailable(false);
    expect(store.state.window.state).toBe('mainShown');
  });

  it('closing the mini window archives the session and returns to the tray', () => {
    store.globalKey();
    expect(store.state.window.state).toBe('miniShown');
    store.closeMini();
    expect(store.state.window.state).toBe('mainHidden');
    expect(store.state.runtime.quit).toBe(false);
  });

  it('the global key follows the three-state logic', () => {
    store.globalKey();
    expect(store.state.window.state).toBe('miniShown');
    store.globalKey();
    expect(store.state.window.state).toBe('miniFocused');
    store.globalKey();
    expect(store.state.window.state).toBe('miniHiddenKept');
  });

  it('expanding the mini window moves the conversation to the main window', () => {
    store.globalKey();
    store.expandMini();
    expect(store.state.window.state).toBe('mainShown');
  });

  it('quitting is the only terminal exit and asks when tasks are running', () => {
    store.requestQuit();
    expect(store.state.window.state).toBe('quitConfirm');
    expect(store.state.ui.quitPromptOpen).toBe(true);
    store.cancelQuit();
    expect(store.state.window.state).toBe('mainShown');
    store.requestQuit();
    store.confirmQuit();
    expect(store.state.runtime.quit).toBe(true);
  });
});

describe('trust model in the store', () => {
  let store: OmniStore;
  beforeEach(() => {
    store = makeStore();
  });

  it('e-stop pauses tasks, freezes approvals and auto-pauses flows, then restores approvals', () => {
    store.engageEStop();
    expect(store.state.eStop).toBe(true);
    for (const approval of store.state.approvals) {
      if (approval.status === 'frozen') expect(approval.frozenFromState).toBeTruthy();
    }
    const frozen = store.state.approvals.filter((approval) => approval.status === 'frozen');
    expect(frozen.length).toBeGreaterThan(0);
    expect(store.state.flows.every((flow) => flow.status !== 'enabled')).toBe(true);

    store.releaseEStop();
    expect(store.state.eStop).toBe(false);
    expect(store.state.approvals.some((approval) => approval.status === 'frozen')).toBe(false);
    // Flows do not come back automatically (§2.5.5).
    expect(store.state.flows.some((flow) => flow.status === 'enabled')).toBe(false);
  });

  it('refuses to approve while the emergency stop is engaged', () => {
    store.engageEStop();
    const id = store.state.approvals[0]?.id as string;
    expect(store.approve(id)).toEqual({ ok: false, error: 'APPR_FROZEN' });
  });

  it('approving a pending approval records it and resumes the task', () => {
    const approval = store.state.approvals.find((entry) => entry.status === 'pending');
    expect(approval).toBeDefined();
    const result = store.approve(approval!.id);
    expect(result.ok).toBe(true);
    const updated = store.state.approvals.find((entry) => entry.id === approval!.id);
    expect(updated?.status).toBe('approved');
    const task = store.state.tasks.find((entry) => entry.id === approval!.taskId);
    expect(['executing', 'succeeded']).toContain(task?.status);
    expect(store.state.auditVerdict.ok).toBe(true);
  });

  it('batch approval refuses high risk items, batch rejection allows them', () => {
    const highRisk = store.state.approvals.find((entry) => entry.riskLevel === 'high');
    expect(highRisk).toBeDefined();
    const approveResult = store.batchApprove([highRisk!.id]);
    expect(approveResult.approved).toEqual([]);
    expect(approveResult.blocked).toEqual([highRisk!.id]);
    expect(store.state.approvals.find((entry) => entry.id === highRisk!.id)?.status).toBe('pending');

    const rejectResult = store.batchReject([highRisk!.id], 'not this week');
    expect(rejectResult.rejected).toEqual([highRisk!.id]);
    expect(store.state.approvals.find((entry) => entry.id === highRisk!.id)?.status).toBe('rejected');
  });

  it('rejection requires a reason', () => {
    const approval = store.state.approvals[0]!;
    expect(store.reject(approval.id, '   ')).toEqual({ ok: false, error: 'reason.required' });
  });

  it('an expired approval cascades into the task instead of leaving it stuck', () => {
    const approval = store.state.approvals.find((entry) => entry.status === 'pending')!;
    store.expireApproval(approval.id);
    const updated = store.state.approvals.find((entry) => entry.id === approval.id);
    expect(updated?.status).toBe('timedOut');
    expect(updated?.lastErrorCode).toBe('APPR_TIMEOUT');
    const task = store.state.tasks.find((entry) => entry.id === approval.taskId);
    // The seeded task applied labels before asking, so it must compensate.
    expect(task?.status).toBe('compensating');
    expect(task?.status).not.toBe('awaitingApproval');

    store.tick(Date.now() + 10_000);
    const settled = store.state.tasks.find((entry) => entry.id === approval.taskId);
    expect(['compensated', 'compensationFailed', 'manual']).toContain(settled?.status);
  });

  it('a changed parameter invalidates the approval snapshot (TOCTOU)', () => {
    const approval = store.state.approvals.find((entry) => entry.status === 'pending')!;
    const task = store.state.tasks.find((entry) => entry.id === approval.taskId)!;
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === task.id
        ? { ...entry, steps: entry.steps.map((step) => (step.id === approval.stepId ? { ...step, input: { ...step.input, count: 999 } } : step)) }
        : entry,
    );
    const result = store.approve(approval.id);
    expect(result).toEqual({ ok: false, error: 'APPR_SNAPSHOT_EXPIRED' });
    expect(store.state.approvals.find((entry) => entry.id === approval.id)?.status).toBe('pending');
  });

  it('rules are created, toggled and deleted with an audit trail', () => {
    const before = store.state.approvalRules.length;
    const created = store.createRule({
      agentId: 'agent-ada',
      service: 'github',
      action: 'issue.label',
      paramsPattern: [{ key: 'repo', allowed: ['acme/omni-web'] }],
      expiresAt: Date.now() + 7 * 24 * HOUR,
      enabled: true,
    });
    expect(created.ok).toBe(true);
    expect(store.state.approvalRules.length).toBe(before + 1);
    store.toggleRule(created.id as string, false);
    expect(store.state.approvalRules.find((rule) => rule.id === created.id)?.enabled).toBe(false);
    store.deleteRule(created.id as string);
    expect(store.state.approvalRules.length).toBe(before);
    expect(store.state.audit.some((event) => event.action === 'approvalRule.create')).toBe(true);
  });
});

describe('planner → task execution', () => {
  it('runs a low-risk plan to completion through the tick loop', () => {
    const store = makeStore();
    store.navigate('chat');
    store.sendPrompt('Back up the workspace', 'agent-nova');
    store.tick(Date.now() + 1000);
    const tasks = store.state.tasks;
    const task = tasks[tasks.length - 1];
    expect(task).toBeDefined();
    expect(task!.intentId).toBe('backupWorkspace');
    expect(task!.agentId).toBe('agent-nova');
    expect(['executing', 'succeeded']).toContain(task!.status);

    for (let index = 0; index < 30; index += 1) {
      store.tick(Date.now() + 4000 + index * 1500);
      const current = store.state.tasks.find((entry) => entry.id === task!.id);
      if (current && ['succeeded', 'failed', 'cancelled', 'awaitingConfirm', 'awaitingApproval'].includes(current.status)) break;
    }
    const settled = store.state.tasks.find((entry) => entry.id === task!.id);
    expect(['succeeded', 'awaitingConfirm', 'awaitingApproval']).toContain(settled?.status);
    expect(store.state.auditVerdict.ok).toBe(true);
  });

  it('a medium-risk plan waits for confirmation instead of running', () => {
    const store = makeStore();
    store.sendPrompt('Review the pull requests in acme/omni-web', 'agent-ada');
    store.tick(Date.now() + 1000);
    const tasks = store.state.tasks;
    const task = tasks[tasks.length - 1]!;
    expect(task.intentId).toBe('reviewPr');
    expect(['awaitingConfirm', 'awaitingApproval']).toContain(task.status);
    if (task.status === 'awaitingConfirm') {
      store.confirmTask(task.id);
      const resumed = store.state.tasks.find((entry) => entry.id === task.id);
      expect(['executing', 'awaitingApproval']).toContain(resumed?.status);
    }
  });

  it('stop generation aborts a plan that was never materialised', () => {
    const store = makeStore();
    const sessionId = store.newSession();
    store.sendPrompt('Research the three vendors', 'agent-ethan');
    expect(store.isPlanning(sessionId)).toBe(true);
    store.stopGeneration(sessionId);
    expect(store.isPlanning(sessionId)).toBe(false);
    expect(store.state.messages.some((message) => message.stopped)).toBe(true);
  });

  it('undoing a reversible successful task rolls it back', () => {
    const store = makeStore();
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === 'task-0001' ? { ...entry, reversibility: 'reversible' } : entry,
    );
    const task = store.state.tasks.find((entry) => entry.id === 'task-0001')!;
    store.undoTask(task.id);
    const rolling = store.state.tasks.find((entry) => entry.id === task.id);
    expect(['rollingBack', 'rolledBack']).toContain(rolling?.status);
    store.tick(Date.now() + 10_000);
    expect(store.state.tasks.find((entry) => entry.id === task.id)?.status).toBe('rolledBack');
  });

  it('retrying a failed task puts it back into execution instead of leaving it queued', () => {
    const store = makeStore();
    // Force the seeded task into a failed state the way a step error would.
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === 'task-0001'
        ? { ...entry, status: 'failed' as const, steps: entry.steps.map((step) => ({ ...step, status: 'done' as const })) }
        : entry,
    );
    store.retryTask('task-0001');
    const retried = store.state.tasks.find((entry) => entry.id === 'task-0001');
    expect(['executing', 'succeeded', 'awaitingApproval', 'awaitingConfirm']).toContain(retried?.status);
    expect(store.state.runtime.jobs.some((job) => job.taskId === 'task-0001')).toBe(true);
  });

  it('an irreversible task cannot be undone and asks for a human instead', () => {
    const store = makeStore();
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === 'task-0001' ? { ...entry, reversibility: 'irreversible' } : entry,
    );
    store.undoTask('task-0001');
    expect(store.state.tasks.find((entry) => entry.id === 'task-0001')?.status).toBe('manual');
  });
});

describe('audit integrity under mutation', () => {
  it('stays valid after a burst of actions and detects tampering', () => {
    const store = makeStore();
    store.minimizeMain();
    store.openMain();
    store.pauseAgent('agent-ada');
    store.resumeAgent('agent-ada');
    store.navigate('settings');
    store.setSettings({ theme: 'dark' });
    store.installSkill('skill-sql');
    expect(verifyAuditChain(store.state.audit).ok).toBe(true);
    store.tamperAudit(3);
    expect(store.state.auditVerdict.ok).toBe(false);
    expect(store.state.auditVerdict.brokenAtSeq).toBeGreaterThanOrEqual(3);
  });

  it('search never returns credentials', () => {
    const store = makeStore();
    const results = store.search('github');
    expect(results.every((result) => !['credential', 'secret'].includes(result.kind))).toBe(true);
  });
});

describe('automation flows', () => {
  it('an auto-paused flow requires an explicit resume', () => {
    const store = makeStore();
    const flow = store.state.flows.find((entry) => entry.status === 'autoPaused')!;
    expect(flow.status).toBe('autoPaused');
    store.setFlowStatus(flow.id, 'resume');
    expect(store.state.flows.find((entry) => entry.id === flow.id)?.status).toBe('enabled');
  });

  it('a disabled flow can be enabled and then paused manually', () => {
    const store = makeStore();
    const flow = store.state.flows.find((entry) => entry.status === 'disabled')!;
    store.setFlowStatus(flow.id, 'enable');
    expect(store.state.flows.find((entry) => entry.id === flow.id)?.status).toBe('enabled');
    store.setFlowStatus(flow.id, 'manualPause');
    expect(store.state.flows.find((entry) => entry.id === flow.id)?.status).toBe('paused');
  });

  it('revoking a credential auto-pauses flows that depended on it', () => {
    const store = makeStore();
    const flow = store.state.flows.find((entry) => entry.id === 'flow-morning')!;
    expect(flow.permissionSnapshot).toContain('gmail.mail.list');
    store.revokeCredential('cred-gmail');
    const updated = store.state.flows.find((entry) => entry.id === flow.id);
    expect(updated?.status).toBe('autoPaused');
    expect(updated?.autoPauseReason).toBe('permissionRevoked');
  });
});


/* ------------------------------------------------------------ persistence */

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('persistence', () => {
  it('round-trips the workspace and hides transient overlays', () => {
    const storage = new MemoryStorage();
    const first = new OmniStore({ storage });
    first.setTheme('dark');
    first.setLocale('zh');
    const sessionId = first.newSession();
    first.setUi({ commandOpen: true, notificationsOpen: true });
    first.flush();

    const second = new OmniStore({ storage });
    expect(second.state.settings.theme).toBe('dark');
    expect(second.state.settings.locale).toBe('zh');
    expect(second.state.sessions.some((session) => session.id === sessionId)).toBe(true);
    // Overlays are per-session, and a restored workspace is never mid-quit.
    expect(second.state.ui.commandOpen).toBe(false);
    expect(second.state.ui.notificationsOpen).toBe(false);
    expect(second.state.runtime.quit).toBe(false);
    expect(second.state.runtime.bootNote).toBe('restored');
    expect(second.state.auditVerdict.ok).toBe(true);
  });

  it('migrates a workspace written by an older schema instead of discarding it', () => {
    const storage = new MemoryStorage();
    const first = new OmniStore({ storage });
    const sessionId = first.newSession();
    first.flush();
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) as string);
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...raw, schemaVersion: SCHEMA_VERSION - 1 }));

    const migrated = new OmniStore({ storage });
    expect(migrated.state.schemaVersion).toBe(SCHEMA_VERSION);
    expect(migrated.state.sessions.some((session) => session.id === sessionId)).toBe(true);
  });

  it('survives a corrupt payload by falling back to a fresh workspace', () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEY, '{not json');
    const store = new OmniStore({ storage });
    expect(store.state.schemaVersion).toBe(SCHEMA_VERSION);
    expect(store.state.agents.length).toBeGreaterThanOrEqual(6);
  });
});
