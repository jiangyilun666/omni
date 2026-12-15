/**
 * §6.5 employee card.
 *
 * The four visual states are deliberately different: paused keeps full contrast
 * (it is a decision, not a problem), disabled drops back and is dashed, error
 * earns a danger edge plus an explanation of how to recover.
 *
 * Issue 9: under the identity block each card answers "what can this employee
 * do?" with a compact capability overview derived from its real configuration
 * (permitted actions, tools, connectors) — never from the role's prose.
 */
import type { Agent, Credential, Skill } from '../../core/types';
import { agentRoleLabel } from '../../core/i18n/seed';
import { Avatar, Button, Card, StatusDot } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';
import { AgentMenu, type AgentActions } from './AgentMenu';
import { CapabilityOverview } from './CapabilityOverview';
import { agentCardState, readableSchedule, statusTone } from './agent-model';

export function AgentCard({
  agent,
  actions,
  skills,
  credentials,
}: {
  agent: Agent;
  actions: AgentActions;
  skills: Skill[];
  credentials: Credential[];
}) {
  const t = useT();
  const state = agentCardState(agent);
  const statusLabel = t(`agentStatus.${agent.status}`);

  const note =
    state === 'paused'
      ? t('agents.state.pausedHint')
      : state === 'disabled'
        ? agent.status === 'offline'
          ? t('agents.state.offlineHint')
          : t('agents.state.disabledHint')
        : state === 'error'
          ? t('agents.state.errorHint')
          : null;

  return (
    <Card padded className={`ag-card ag-card--${state}`}>
      <div className="ag-card__head">
        <Avatar name={agent.name} size={40} />
        <div className="grow">
          <div className="ag-card__name truncate">{agent.name}</div>
          <div className="ag-card__role truncate">{agentRoleLabel(agent, t)}</div>
        </div>
        <AgentMenu agent={agent} actions={actions} />
      </div>

      <div className="ag-card__state">
        <StatusDot tone={statusTone(agent.status)} label={statusLabel} />
        <span className="fs-tag subtle truncate">{readableSchedule(agent.schedule)}</span>
      </div>

      <CapabilityOverview agent={agent} skills={skills} credentials={credentials} variant="card" />

      {note ? <p className="ag-card__note">{note}</p> : null}

      <div className="ag-card__foot">
        <Button size="sm" variant="ghost" iconRight="i-arrow-right" onClick={() => actions.open(agent)}>
          {t('agents.openWorkbench')}
        </Button>
        <span className="ag-card__metric" title={t('agents.completedToday')}>
          <Icon name="i-check" size={13} />
          {t('agents.completedTodayShort', { n: agent.completedToday })}
        </span>
      </div>
    </Card>
  );
}
