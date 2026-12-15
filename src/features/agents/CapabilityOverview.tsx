/**
 * Issue 9 — "what this employee can do".
 *
 * One derivation (`capabilitiesFor`) with three presentations:
 *   - `card`:  the compact block on the employee card
 *   - `full`:  the workbench rail section
 *   - `AbilityChips` / `ConnectorChips` / `ToolChips`: the pieces the dense list
 *     row reuses
 *
 * "Can" lists end-to-end flows the employee's grants fully cover (planner
 * intents whose every step is permitted); "Actions" lists the individual
 * `service.action` grants; "Tools" are the employee's skills; "Connectors" are
 * the services those grants touch. Nothing is inferred from role or persona, so
 * the overview cannot advertise work the employee is not permitted to do.
 */
import { useMemo } from 'react';
import { agentRoleLabel } from '../../core/i18n/seed';
import type { Agent, Credential, Skill } from '../../core/types';
import { useT } from '../../core/i18n';
import { Icon } from '../../design/Icon';
import { Tooltip } from '../../design/ui';
import { PermissionTags } from './PermissionTags';
import {
  capabilitiesFor,
  type CapabilityAbility,
  type CapabilityConnector,
  type CapabilitySkill,
} from './agent-model';

/* ------------------------------------------------------------- abilities */

/**
 * End-to-end flows, e.g. "Review open pull requests". The title is the planner
 * intent's own localized title, so the wording is identical to what the task
 * will be called after it is started.
 */
export function AbilityChips({ abilities, max }: { abilities: CapabilityAbility[]; max?: number }) {
  const t = useT();
  if (abilities.length === 0) {
    return <span className="fs-tag subtle">{t('agents.caps.noAbilities')}</span>;
  }
  const shown = typeof max === 'number' ? abilities.slice(0, max) : abilities;
  const rest = abilities.slice(shown.length);
  return (
    <span className="ag-abils">
      {shown.map((ability) => (
        <span
          key={ability.id}
          className={`ag-abil${ability.connected ? '' : ' ag-abil--off'}`}
          title={ability.connected ? t(ability.titleKey) : t('agents.caps.notConnectedHint')}
        >
          {ability.connected ? null : <Icon name="i-alert" size={11} />}
          <span className="ag-abil__title">{t(ability.titleKey)}</span>
          {ability.connected ? null : <span className="ag-abil__state">{t('agents.caps.notConnected')}</span>}
        </span>
      ))}
      {rest.length > 0 ? (
        <Tooltip label={rest.map((ability) => t(ability.titleKey)).join(' · ')}>
          <span
            className="ag-abil ag-abil--more"
            tabIndex={0}
            role="note"
            aria-label={t('agents.caps.allAbilities', { n: abilities.length })}
            title={rest.map((ability) => t(ability.titleKey)).join(' · ')}
          >
            {t('agents.caps.more', { n: rest.length })}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

/* ------------------------------------------------------------------ tools */

export function ToolChips({ tools, max }: { tools: CapabilitySkill[]; max?: number }) {
  const t = useT();
  if (tools.length === 0) {
    return <span className="fs-tag subtle">{t('workbench.left.noSkills')}</span>;
  }
  const shown = typeof max === 'number' ? tools.slice(0, max) : tools;
  const rest = tools.slice(shown.length);
  return (
    <span className="ag-tools">
      {shown.map((tool) => (
        <span className="tag" key={tool.id} title={tool.id}>
          <span className="truncate">{tool.name}</span>
        </span>
      ))}
      {rest.length > 0 ? (
        <Tooltip label={rest.map((tool) => tool.name).join(' · ')}>
          <span
            className="tag ag-tools__more"
            tabIndex={0}
            role="note"
            aria-label={t('agents.caps.allTools', { n: tools.length })}
            title={rest.map((tool) => tool.name).join(' · ')}
          >
            {t('agents.caps.more', { n: rest.length })}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

/* ------------------------------------------------------------- connectors */

/**
 * `verbose` (workbench): every connector states Connected / Not connected with
 * an icon. Compact (card, list row): connected connectors show just their name;
 * a connector whose actions would be refused shows the state in words too, so
 * the warning is never colour-only or icon-only.
 */
export function ConnectorChips({
  connectors,
  verbose,
}: {
  connectors: CapabilityConnector[];
  verbose?: boolean;
}) {
  const t = useT();
  if (connectors.length === 0) {
    return <span className="fs-tag subtle">{t('agents.caps.noConnectors')}</span>;
  }
  return (
    <span className="ag-conns">
      {connectors.map((connector) => {
        const state = connector.connected ? t('agents.caps.connected') : t('agents.caps.notConnected');
        const title = connector.connected ? state : t('agents.caps.notConnectedHint');
        return (
          <span
            key={connector.service}
            className={`ag-conn${connector.connected ? '' : ' ag-conn--off'}`}
            title={title}
          >
            {verbose || !connector.connected ? (
              <Icon name={connector.connected ? 'i-check' : 'i-alert'} size={11} />
            ) : null}
            <span className="ag-conn__name">{connector.label}</span>
            {verbose || !connector.connected ? <span className="ag-conn__state">{state}</span> : null}
          </span>
        );
      })}
    </span>
  );
}

/* --------------------------------------------------------------- overview */

export function CapabilityOverview({
  agent,
  skills,
  credentials,
  variant,
}: {
  agent: Agent;
  skills: Skill[];
  credentials: Credential[];
  variant: 'card' | 'full';
}) {
  const t = useT();
  const capabilities = useMemo(() => capabilitiesFor(agent, skills, credentials, t), [agent, skills, credentials, t]);
  const permissions = capabilities.actions.map((action) => action.permission);
  const summary = t('agents.caps.summary', {
    abilities: capabilities.abilities.length,
    skills: capabilities.skills.length,
    actions: capabilities.actions.length,
    connectors: capabilities.connectors.length,
  });

  if (variant === 'full') {
    return (
      <div className="wb-caps">
        <span className="wb-section__title">{t('agents.caps.title')}</span>
        <p className="wb-caps__summary">{summary}</p>

        <div className="wb-cap-row">
          <span className="wb-cap-row__label">{t('agents.caps.can')}</span>
          <AbilityChips abilities={capabilities.abilities} />
        </div>

        <div className="wb-cap-row">
          <span className="wb-cap-row__label">{t('agents.caps.actions')}</span>
          {permissions.length === 0 ? (
            <span className="fs-tag subtle">{t('agents.caps.empty')}</span>
          ) : (
            <PermissionTags permissions={permissions} max={4} allTooltip />
          )}
        </div>

        <div className="wb-cap-row">
          <span className="wb-cap-row__label">{t('agents.caps.tools')}</span>
          <ToolChips tools={capabilities.skills} />
        </div>

        <div className="wb-cap-row">
          <span className="wb-cap-row__label">{t('agents.caps.connectors')}</span>
          <ConnectorChips connectors={capabilities.connectors} verbose />
        </div>
      </div>
    );
  }

  return (
    <div className="ag-cap">
      <p className="ag-cap__summary">{summary}</p>

      <div className="ag-cap__row">
        <span className="ag-cap__label">{t('agents.caps.can')}</span>
        <AbilityChips abilities={capabilities.abilities} />
      </div>

      <div className="ag-cap__row">
        <span className="ag-cap__label">{t('agents.caps.actions')}</span>
        {permissions.length === 0 ? (
          <span className="fs-tag subtle">{t('agents.caps.empty')}</span>
        ) : (
          <PermissionTags permissions={permissions} max={3} />
        )}
      </div>

      <div className="ag-cap__row">
        <span className="ag-cap__label">{t('agents.caps.tools')}</span>
        <ToolChips tools={capabilities.skills} max={2} />
      </div>

      <div className="ag-cap__row">
        <span className="ag-cap__label">{t('agents.caps.connectors')}</span>
        <ConnectorChips connectors={capabilities.connectors} />
      </div>
    </div>
  );
}
