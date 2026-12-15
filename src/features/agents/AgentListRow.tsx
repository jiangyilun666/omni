/**
 * §6.5 dense list row — the same fields as the card, packed into a table so a
 * power user can scan sixteen employees without scrolling.
 *
 * Issue 9: the "Can do" column is the employee's capability overview in
 * one-line form (real permitted actions, humanised, raw ids in `title`), and
 * "Connectors" is the services those grants live on.
 */
import type { Agent, Credential, Skill } from '../../core/types';
import { agentRoleLabel } from '../../core/i18n/seed';
import { Avatar, StatusDot } from '../../design/ui';
import { useT } from '../../core/i18n';
import { AgentMenu, type AgentActions } from './AgentMenu';
import { AbilityChips, ConnectorChips } from './CapabilityOverview';
import { PermissionTags } from './PermissionTags';
import { capabilitiesFor, readableSchedule, statusTone } from './agent-model';

export function AgentListRow({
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
  const capabilities = capabilitiesFor(agent, skills, credentials, t);
  const permissions = capabilities.actions.map((action) => action.permission);
  const toolNames = capabilities.skills.map((tool) => tool.name).join(' · ');
  // Prefer end-to-end abilities; an employee whose grants do not cover any full
  // flow yet still shows the individual actions it is allowed to take.
  const hasAbilities = capabilities.abilities.length > 0;

  return (
    <tr>
      <td>
        <div className="ag-list__person">
          <Avatar name={agent.name} size={30} />
          <div style={{ minWidth: 0 }}>
            <div className="ag-list__name truncate">{agent.name}</div>
            <div className="fs-tag subtle truncate">{agentRoleLabel(agent, t)}</div>
          </div>
        </div>
      </td>
      <td>
        <div className="stack" style={{ gap: 2 }}>
          <StatusDot tone={statusTone(agent.status)} label={t(`agentStatus.${agent.status}`)} />
          <span className="fs-tag subtle mono nowrap">{readableSchedule(agent.schedule)}</span>
        </div>
      </td>
      <td className="ag-list__can">
        {hasAbilities ? (
          <AbilityChips abilities={capabilities.abilities} max={1} />
        ) : permissions.length === 0 ? (
          <span className="fs-tag subtle">{t('agents.caps.empty')}</span>
        ) : (
          <PermissionTags permissions={permissions} max={2} />
        )}
      </td>
      <td className="ag-list__tools" title={toolNames}>
        {capabilities.skills.length === 0 ? (
          <span className="fs-tag subtle">—</span>
        ) : (
          <span className="ag-list__tools-text">
            {capabilities.skills[0]?.name}
            {capabilities.skills.length > 1 ? ` +${capabilities.skills.length - 1}` : ''}
          </span>
        )}
      </td>
      <td>
        <ConnectorChips connectors={capabilities.connectors} />
      </td>
      <td className="tabular nowrap">{agent.completedToday}</td>
      <td>
        {/* one menu per row: its first item is "Open workbench", which keeps the
            dense table narrow enough to fit 1024px without horizontal scroll */}
        <div className="ag-list__actions">
          <AgentMenu agent={agent} actions={actions} />
        </div>
      </td>
    </tr>
  );
}
