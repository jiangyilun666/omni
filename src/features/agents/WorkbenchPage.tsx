/**
 * §6.6 Workbench — one employee in three columns:
 * profile/state (260px) · conversation + live execution (fluid) · tasks,
 * memory and performance (300px). Below 1100px it collapses to one column.
 *
 * A missing or unknown route id never throws: the page falls back to a chooser.
 */
import { useEffect, useRef, useState } from 'react';
import { agentRoleLabel } from '../../core/i18n/seed';
import type { Agent } from '../../core/types';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Progress,
  SectionHeader,
  Spinner,
  StatusDot,
  useToast,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useI18n, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
// Registers the feature string table (side effect) before anything renders.
import './strings';
import './agents.css';
import { AgentComposer } from './AgentComposer';
import { AgentsErrorBoundary, AgentsSkeleton } from './AgentsStates';
import { ConfirmDialog } from './ConfirmDialog';
import { HireWizard } from './HireWizard';
import { CapabilityOverview } from './CapabilityOverview';
import {
  activeTaskFor,
  averageSteps,
  currentStep,
  memoryForAgent,
  readableSchedule,
  statusTone,
  stepProgress,
  taskStatusTone,
  tasksForAgent,
  threadTasks,
} from './agent-model';

const PAUSEABLE: Agent['status'][] = ['standby', 'working', 'onDuty'];

export default function WorkbenchPage() {
  return (
    <AgentsErrorBoundary>
      <WorkbenchRoute />
    </AgentsErrorBoundary>
  );
}

function WorkbenchRoute() {
  const t = useT();
  const store = useStore();
  const agents = useAppState((state) => state.agents);
  const agentId = useAppState((state) => state.ui.params.id ?? state.ui.selectedAgentId ?? null);
  const booting = useAppState((state) => state.runtime.lastTick === state.bootedAt);
  const [wizardOpen, setWizardOpen] = useState(false);

  const agent = agentId ? (agents.find((entry) => entry.id === agentId) ?? null) : null;

  if (booting) {
    return (
      <div className="page page--wide ag-page">
        <SectionHeader title={t('workbench.title')} description={t('workbench.desc')} />
        <AgentsSkeleton view="cards" count={3} />
      </div>
    );
  }

  return (
    <>
      {agent ? (
        <EmployeeWorkbench agent={agent} />
      ) : (
        <WorkbenchChooser agents={agents} requestedId={agentId} onHire={() => setWizardOpen(true)} />
      )}
      <HireWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onHired={(id) => store.navigate('workbench', { id })}
      />
    </>
  );
}

/* --------------------------------------------------------------- chooser */

function WorkbenchChooser({
  agents,
  requestedId,
  onHire,
}: {
  agents: Agent[];
  requestedId: string | null;
  onHire: () => void;
}) {
  const t = useT();
  const store = useStore();

  return (
    <div className="page page--narrow ag-page">
      <SectionHeader
        title={t('workbench.chooser.title')}
        description={t('workbench.chooser.desc')}
        actions={
          <Button variant="primary" icon="i-plus" onClick={onHire}>
            {t('workbench.hire')}
          </Button>
        }
      />
      {requestedId ? (
        <div className="mb-3">
          <Alert tone="warn" title={t('workbench.chooser.unknown')}>
            {t('workbench.chooser.unknownDesc')}
          </Alert>
        </div>
      ) : null}
      {agents.length === 0 ? (
        <Card>
          <EmptyState
            icon="i-users"
            title={t('workbench.empty.title')}
            description={t('workbench.empty.desc')}
            action={
              <Button variant="primary" icon="i-plus" onClick={onHire}>
                {t('workbench.hire')}
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="wb-chooser">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="wb-chooser__row"
              onClick={() => store.navigate('workbench', { id: agent.id })}
            >
              <Avatar name={agent.name} size={34} />
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="fw-500 truncate" style={{ display: 'block' }}>
                  {agent.name}
                </span>
                <span className="fs-tag subtle truncate" style={{ display: 'block' }}>
                  {agentRoleLabel(agent, t)} · {t(`agentStatus.${agent.status}`)} · {t('agents.skillsCount', { n: agent.skills.length })}
                </span>
              </span>
              <span className="fs-xs subtle">{t('workbench.chooser.open')}</span>
              <Icon name="i-arrow-right" size={14} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- workbench */

function EmployeeWorkbench({ agent }: { agent: Agent }) {
  const t = useT();
  const { formatRelative } = useI18n();
  const store = useStore();
  const toast = useToast();

  const tasks = useAppState((state) => state.tasks);
  const memories = useAppState((state) => state.memories);
  const skills = useAppState((state) => state.skills);
  const credentials = useAppState((state) => state.credentials);
  const planning = useAppState((state) => (state.runtime.pending ?? []).some((entry) => entry.agentId === agent.id));

  const [confirm, setConfirm] = useState<'stop' | 'recover' | null>(null);

  const thread = threadTasks(tasks, agent.id);
  const recent = tasksForAgent(tasks, agent.id);
  const active = activeTaskFor(tasks, agent.id);
  const relevant = memoryForAgent(agent, skills, memories, 4);
  const step = active ? currentStep(active) : undefined;
  const progress = active ? stepProgress(active) : 0;
  const successPct = Math.round(agent.successRate * 100);
  const avg = averageSteps(recent);

  const threadRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = threadRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [thread.length, planning, active?.id, active?.updatedAt, active?.steps.length]);

  const canPause = PAUSEABLE.includes(agent.status);

  return (
    <div className="page page--wide ag-page">
      <SectionHeader
        title={t('workbench.title')}
        description={t('workbench.desc')}
        actions={
          <Button variant="ghost" icon="i-users" onClick={() => store.navigate('agents')}>
            {t('workbench.chooser.all')}
          </Button>
        }
      />

      <div className="wb">
        {/* ------------------------------------------------------ left column */}
        <div className="wb__col">
          <Card padded as="section">
            <div className="wb-profile">
              <Avatar name={agent.name} size={56} />
              <div style={{ minWidth: 0 }}>
                <div className="wb-profile__name truncate">{agent.name}</div>
                <div className="wb-profile__role truncate">{agentRoleLabel(agent, t)}</div>
              </div>
              <StatusDot tone={statusTone(agent.status)} label={t(`agentStatus.${agent.status}`)} />
            </div>

            <div className="wb-caps mt-4">
              <CapabilityOverview agent={agent} skills={skills} credentials={credentials} variant="full" />
            </div>

            <div className="wb-section mt-4">
              <span className="wb-section__title">{t('workbench.left.schedule')}</span>
              <span className="fs-xs muted row" style={{ gap: 6 }}>
                <Icon name="i-clock" size={13} />
                {readableSchedule(agent.schedule)}
              </span>
            </div>

            <div className="wb-actions mt-4">
              {agent.status === 'paused' ? (
                <Button
                  icon="i-refresh"
                  onClick={() => {
                    store.resumeAgent(agent.id);
                    toast.push({ message: t('agents.toast.resumed', { name: agent.name }), tone: 'success' });
                  }}
                >
                  {t('workbench.left.resume')}
                </Button>
              ) : agent.status === 'disabled' ? (
                <Button
                  icon="i-power"
                  onClick={() => {
                    store.setAgentEnabled(agent.id, true);
                    toast.push({ message: t('agents.toast.enabled', { name: agent.name }) });
                  }}
                >
                  {t('workbench.left.enable')}
                </Button>
              ) : agent.status === 'error' ? (
                <Button icon="i-refresh" onClick={() => setConfirm('recover')}>
                  {t('agents.recover.action')}
                </Button>
              ) : (
                <Button
                  icon="i-pause"
                  disabled={!canPause}
                  onClick={() => {
                    store.pauseAgent(agent.id);
                    toast.push({ message: t('agents.toast.paused', { name: agent.name }) });
                  }}
                >
                  {t('workbench.left.pause')}
                </Button>
              )}
              <Button
                variant="danger-ghost"
                icon="i-stop"
                disabled={!canPause && agent.status !== 'paused'}
                onClick={() => setConfirm('stop')}
              >
                {t('workbench.left.stop')}
              </Button>
            </div>
          </Card>
        </div>

        {/* ---------------------------------------------------- centre column */}
        <div className="wb__col">
          <Card as="section">
            <div className="row between" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <div>
                <div className="fw-600">{t('workbench.thread.title')}</div>
                <div className="fs-tag subtle">{t('workbench.thread.desc')}</div>
              </div>
              <Badge tone="neutral">{thread.length}</Badge>
            </div>

            <div className="wb-thread" ref={threadRef} aria-live="polite">
              {thread.length === 0 && !planning ? (
                <EmptyState
                  icon="i-chat"
                  title={t('workbench.thread.empty')}
                  description={t('workbench.thread.emptyDesc')}
                />
              ) : null}

              {thread.map((task) => (
                <div key={task.id} className="stack" style={{ gap: 'var(--sp-3)' }}>
                  <div className="wb-msg wb-msg--user">
                    <div className="wb-msg__meta">
                      {t('common.you')} · {formatRelative(task.createdAt)}
                    </div>
                    <div className="wb-bubble">{task.prompt}</div>
                  </div>
                  <div className="wb-msg wb-msg--agent">
                    <div className="wb-msg__meta">
                      {agent.name} · {formatRelative(task.updatedAt)}
                    </div>
                    <div className="wb-bubble">
                      <div className="wb-bubble__head">
                        <span className="wb-bubble__title">{task.title}</span>
                        <Badge tone={taskStatusTone(task.status)}>{t(`status.${task.status}`)}</Badge>
                      </div>
                      <div className="fs-xs muted">
                        {t('workbench.thread.summary', { n: task.steps.length, status: t(`status.${task.status}`) })}
                      </div>
                      <div className="wb-bubble__foot">
                        <Button
                          size="sm"
                          variant="text"
                          iconRight="i-arrow-right"
                          onClick={() => store.navigate('task', { id: task.id })}
                        >
                          {t('workbench.thread.openTask')}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              {planning ? (
                <div className="wb-msg wb-msg--agent">
                  <div className="wb-msg__meta">{agent.name}</div>
                  <div className="wb-bubble row" style={{ gap: 8 }}>
                    <Spinner size={12} />
                    <span>{t('workbench.thread.planning')}</span>
                    <span className="fs-tag subtle">{t('workbench.thread.planningDesc')}</span>
                  </div>
                </div>
              ) : null}
            </div>
          </Card>

          {active ? (
            <div className="wb-exec">
              <div className="wb-exec__head">
                <span className="wb-exec__pulse">
                  <Spinner size={12} />
                  <Icon name="i-stop" size={13} />
                  {t('workbench.exec.title')}
                </span>
                <Badge tone={taskStatusTone(active.status)}>{t(`status.${active.status}`)}</Badge>
              </div>
              <div className="wb-exec__step" aria-live="polite">
                <span className="truncate">{step ? t(step.titleKey) : t('workbench.exec.waiting')}</span>
                <span className="fs-tag subtle">
                  {t('workbench.exec.step', { n: step ? step.index + 1 : 0, total: active.steps.length })}
                </span>
              </div>
              <Progress value={progress} label={t('workbench.exec.progress')} />
              <div className="wb-exec__foot">
                <span className="truncate">{active.title}</span>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  icon="i-stop"
                  onClick={() => {
                    store.cancelTask(active.id);
                    toast.push({ message: t('workbench.exec.stopped', { title: active.title }), tone: 'warn' });
                  }}
                >
                  {t('workbench.exec.stop')}
                </Button>
              </div>
            </div>
          ) : null}

          <AgentComposer agent={agent} />
        </div>

        {/* ----------------------------------------------------- right column */}
        <div className="wb__col">
          <Card className="wb-card" as="section">
            <div className="wb-card__head">
              <span className="wb-card__title">{t('workbench.right.tasks')}</span>
              <Badge tone="neutral">{recent.length}</Badge>
            </div>
            {recent.length === 0 ? (
              <MiniEmpty title={t('workbench.right.tasksEmpty')} description={t('workbench.right.tasksEmptyDesc')} />
            ) : (
              <>
                {recent.slice(0, 5).map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    className="wb-task"
                    onClick={() => store.navigate('task', { id: task.id })}
                  >
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="wb-task__title">{task.title}</span>
                      <span className="wb-task__meta">
                        <Badge tone={taskStatusTone(task.status)}>{t(`status.${task.status}`)}</Badge>
                        {formatRelative(task.updatedAt)}
                      </span>
                    </span>
                  </button>
                ))}
                {recent.length > 5 ? (
                  <Button size="sm" variant="text" iconRight="i-arrow-right" onClick={() => store.navigate('tasks')}>
                    {t('workbench.right.seeAll')}
                  </Button>
                ) : null}
              </>
            )}
          </Card>

          <Card className="wb-card" as="section">
            <div className="wb-card__head">
              <span className="wb-card__title">{t('workbench.right.memory')}</span>
              {relevant.length > 0 ? (
                <Button
                  size="sm"
                  variant="text"
                  iconRight="i-arrow-right"
                  onClick={() => store.navigate('memory')}
                >
                  {t('workbench.right.memoryOpen')}
                </Button>
              ) : null}
            </div>
            {relevant.length === 0 ? (
              <MiniEmpty title={t('workbench.right.memoryEmpty')} description={t('workbench.right.memoryEmptyDesc')} />
            ) : (
              relevant.map((memory) => (
                <div className={`wb-mem${memory.flaggedPoison ? ' wb-mem--flagged' : ''}`} key={memory.id}>
                  <div className="wb-mem__text">{memory.content}</div>
                  <div className="wb-mem__meta">
                    {memory.flaggedPoison ? (
                      <Badge tone="danger">{t('workbench.right.flagged')}</Badge>
                    ) : null}
                    {memory.trustLevel === 'untrusted' ? (
                      <Badge tone="danger">{t('workbench.right.untrusted')}</Badge>
                    ) : null}
                    {memory.tags.slice(0, 3).map((tag) => (
                      <span className="tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                    <span className="truncate">{memory.source}</span>
                  </div>
                </div>
              ))
            )}
          </Card>

          <Card className="wb-card" as="section">
            <div className="wb-card__head">
              <span className="wb-card__title">{t('workbench.right.perf')}</span>
            </div>
            <div className="wb-perf">
              <div className="wb-perf__row">
                <span>{t('workbench.right.completed')}</span>
                <span className="wb-perf__value">{agent.completedToday}</span>
              </div>
              <div>
                <div className="wb-perf__row">
                  <span>{t('workbench.right.successRate')}</span>
                  <span className="wb-perf__value">{successPct}%</span>
                </div>
                <Progress
                  value={successPct}
                  tone={successPct >= 80 ? 'success' : 'danger'}
                  label={t('workbench.right.successBar', { pct: successPct })}
                />
              </div>
              <div className="wb-perf__row">
                <span>{t('workbench.right.avgSteps')}</span>
                <span className="wb-perf__value">{avg === null ? '—' : avg}</span>
              </div>
            </div>
            {recent.length === 0 ? <p className="fs-tag subtle">{t('workbench.right.perfEmptyDesc')}</p> : null}
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm === 'recover'
            ? t('agents.recover.title', { name: agent.name })
            : t('agents.stop.title', { name: agent.name })
        }
        description={confirm === 'recover' ? t('agents.recover.body') : t('agents.stop.body')}
        confirmLabel={confirm === 'recover' ? t('agents.recover.confirm') : t('common.stop')}
        tone={confirm === 'recover' ? 'primary' : 'danger'}
        onConfirm={() => {
          if (confirm === 'recover') {
            store.recoverAgent(agent.id);
            toast.push({ message: t('agents.toast.recovered', { name: agent.name }), tone: 'success' });
            return;
          }
          store.stopAgent(agent.id);
          toast.push({ message: t('agents.toast.stopped', { name: agent.name }) });
        }}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- helpers */

function MiniEmpty({ title, description }: { title: string; description: string }) {
  return (
    <div className="stack" style={{ gap: 3, padding: 'var(--sp-2) 0' }}>
      <span className="fs-xs fw-500">{title}</span>
      <span className="fs-tag subtle" style={{ lineHeight: 'var(--lh-normal)' }}>
        {description}
      </span>
    </div>
  );
}
