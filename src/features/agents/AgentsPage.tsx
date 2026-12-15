/**
 * §6.5 Agents page — the employee roster.
 *
 * Header: title, description, live count, Cards/List toggle, status filter and
 * Hire. Both views expose exactly the same data and the same menu, so switching
 * view never hides a capability.
 */
import { useMemo, useState } from 'react';
import type { Agent } from '../../core/types';
import { Badge, Button, Card, EmptyState, Segmented, Select, SectionHeader, useToast } from '../../design/ui';
import { useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
// Registers the feature string table (side effect) before anything renders.
import './strings';
import './agents.css';
import { AgentCard } from './AgentCard';
import { AgentListRow } from './AgentListRow';
import type { AgentActions } from './AgentMenu';
import { AgentsErrorBoundary, AgentsSkeleton } from './AgentsStates';
import { ConfirmDialog } from './ConfirmDialog';
import { EmployeeSettings } from './EmployeeSettings';
import { HireWizard } from './HireWizard';
import { AGENT_FILTERS, filterAgents, type AgentStatusFilter } from './agent-model';

type ViewMode = 'cards' | 'list';

interface PendingConfirm {
  kind: 'stop' | 'delete' | 'recover';
  agent: Agent;
}

export default function AgentsPage() {
  return (
    <AgentsErrorBoundary>
      <AgentsRoster />
    </AgentsErrorBoundary>
  );
}

function AgentsRoster() {
  const t = useT();
  const store = useStore();
  const toast = useToast();

  const agents = useAppState((state) => state.agents);
  // Needed by the capability overview: tool names come from the catalogue and
  // connector state comes from the credential records.
  const skills = useAppState((state) => state.skills);
  const credentials = useAppState((state) => state.credentials);
  /** The store restores the workspace synchronously; the first engine tick is
   *  what settles it. Until then the roster is a skeleton, not an empty state. */
  const booting = useAppState((state) => state.runtime.lastTick === state.bootedAt);

  const [view, setView] = useState<ViewMode>('cards');
  const [filter, setFilter] = useState<AgentStatusFilter>('all');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);

  const visible = filterAgents(agents, filter);
  const profileAgent = profileId ? (agents.find((agent) => agent.id === profileId) ?? null) : null;

  const actions = useMemo<AgentActions>(
    () => ({
      open: (agent) => store.navigate('workbench', { id: agent.id }),
      pause: (agent) => {
        store.pauseAgent(agent.id);
        toast.push({ message: t('agents.toast.paused', { name: agent.name }) });
      },
      resume: (agent) => {
        store.resumeAgent(agent.id);
        toast.push({ message: t('agents.toast.resumed', { name: agent.name }), tone: 'success' });
      },
      stop: (agent) => setConfirm({ kind: 'stop', agent }),
      recover: (agent) => setConfirm({ kind: 'recover', agent }),
      duplicate: (agent) => {
        const copyName = `${agent.name}${t('agents.copySuffix')}`;
        store.hireAgent({
          name: copyName,
          role: agent.role,
          roleKey: agent.roleKey,
          persona: agent.persona,
          skills: [...agent.skills],
          permissions: [...agent.permissions],
          schedule: agent.schedule,
        });
        toast.push({ message: t('agents.toast.duplicated', { name: copyName }), tone: 'success' });
      },
      settings: (agent) => setProfileId(agent.id),
      remove: (agent) => setConfirm({ kind: 'delete', agent }),
      setEnabled: (agent, enabled) => {
        store.setAgentEnabled(agent.id, enabled);
        toast.push({
          message: enabled ? t('agents.toast.enabled', { name: agent.name }) : t('agents.toast.disabled', { name: agent.name }),
        });
      },
    }),
    [store, t, toast],
  );

  function runConfirm() {
    if (!confirm) return;
    const { agent, kind } = confirm;
    if (kind === 'recover') {
      store.recoverAgent(agent.id);
      toast.push({ message: t('agents.toast.recovered', { name: agent.name }), tone: 'success' });
      return;
    }
    // Stop first: deleting or stopping an employee that is mid-task would
    // otherwise leave running tasks behind, pointing at an id that is gone.
    store.stopAgent(agent.id);
    if (kind === 'stop') {
      toast.push({ message: t('agents.toast.stopped', { name: agent.name }) });
      return;
    }
    store.deleteAgent(agent.id);
    toast.push({ message: t('agents.toast.deleted', { name: agent.name }), tone: 'success' });
  }

  const confirmTitle = confirm
    ? confirm.kind === 'delete'
      ? t('agents.delete.title', { name: confirm.agent.name })
      : confirm.kind === 'recover'
        ? t('agents.recover.title', { name: confirm.agent.name })
        : t('agents.stop.title', { name: confirm.agent.name })
    : '';
  const confirmBody = confirm
    ? confirm.kind === 'delete'
      ? t('agents.delete.body')
      : confirm.kind === 'recover'
        ? t('agents.recover.body')
        : t('agents.stop.body')
    : '';
  const confirmLabel = confirm
    ? confirm.kind === 'delete'
      ? t('agents.delete.confirm')
      : confirm.kind === 'recover'
        ? t('agents.recover.confirm')
        : t('common.stop')
    : '';

  return (
    <div className="page page--wide ag-page">
      <SectionHeader
        title={
          <span className="row" style={{ gap: 10 }}>
            {t('agents.title')}
            <Badge tone="neutral">{t('agents.count', { n: visible.length })}</Badge>
          </span>
        }
        description={t('agents.desc')}
        actions={
          <>
            <Segmented<ViewMode>
              ariaLabel={t('agents.view.aria')}
              value={view}
              onChange={setView}
              options={[
                { value: 'cards', label: t('agents.view.cards') },
                { value: 'list', label: t('agents.view.list') },
              ]}
            />
            <Select
              aria-label={t('agents.filter.aria')}
              value={filter}
              style={{ width: 152 }}
              onChange={(event) => setFilter(event.target.value as AgentStatusFilter)}
            >
              {AGENT_FILTERS.map((option) => (
                <option key={option} value={option}>
                  {option === 'all' ? t('common.all') : t(`agentStatus.${option}`)}
                </option>
              ))}
            </Select>
            <Button variant="primary" icon="i-plus" onClick={() => setWizardOpen(true)}>
              {t('agents.hire')}
            </Button>
          </>
        }
      />

      {booting ? (
        <AgentsSkeleton view={view} />
      ) : agents.length === 0 ? (
        <Card>
          <EmptyState
            icon="i-users"
            title={t('agents.empty.title')}
            description={t('agents.empty.desc')}
            action={
              <Button variant="primary" icon="i-plus" onClick={() => setWizardOpen(true)}>
                {t('agents.hire')}
              </Button>
            }
          />
        </Card>
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            icon="i-filter"
            title={t('agents.emptyFilter.title')}
            description={t('agents.emptyFilter.desc')}
            action={
              <Button icon="i-refresh" onClick={() => setFilter('all')}>
                {t('agents.emptyFilter.action')}
              </Button>
            }
          />
        </Card>
      ) : view === 'cards' ? (
        <div className="grid-cards">
          {visible.map((agent) => (
            <AgentCard key={agent.id} agent={agent} actions={actions} skills={skills} credentials={credentials} />
          ))}
        </div>
      ) : (
        <Card className="ag-list">
          <table className="table">
            <thead>
              <tr>
                <th>{t('agents.list.col.employee')}</th>
                <th>{t('agents.list.col.status')}</th>
                <th>{t('agents.list.col.can')}</th>
                <th>{t('agents.caps.tools')}</th>
                <th>{t('agents.caps.connectors')}</th>
                <th>{t('agents.list.col.completed')}</th>
                <th style={{ textAlign: 'right' }}>{t('agents.list.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((agent) => (
                <AgentListRow key={agent.id} agent={agent} actions={actions} skills={skills} credentials={credentials} />
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <HireWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onHired={(agentId) => store.navigate('workbench', { id: agentId })}
      />

      <ConfirmDialog
        open={confirm !== null}
        title={confirmTitle}
        description={confirmBody}
        confirmLabel={confirmLabel}
        onConfirm={runConfirm}
        onClose={() => setConfirm(null)}
      />

      <EmployeeSettings agent={profileAgent} open={profileAgent !== null} onClose={() => setProfileId(null)} />
    </div>
  );
}
