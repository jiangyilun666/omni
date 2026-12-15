/**
 * The employee action menu, shared by the card and the dense list so both offer
 * exactly the same affordances — and the same reasons when one is unavailable.
 *
 * The item set follows the agent lifecycle (§2.5.3): only transitions the state
 * machine actually accepts are offered, so `error` gets "Clear error" while
 * `offline` gets no state control at all (it is restored on the next app start).
 */
import type { Agent } from '../../core/types';
import type { MenuItemSpec } from '../../design/ui';
import { Dropdown } from '../../design/ui';
import { useT } from '../../core/i18n';

/** Every side effect the two views may trigger; the page owns the dialogs. */
export interface AgentActions {
  open: (agent: Agent) => void;
  pause: (agent: Agent) => void;
  resume: (agent: Agent) => void;
  stop: (agent: Agent) => void;
  recover: (agent: Agent) => void;
  duplicate: (agent: Agent) => void;
  settings: (agent: Agent) => void;
  remove: (agent: Agent) => void;
  setEnabled: (agent: Agent, enabled: boolean) => void;
}

const RUNNING: Agent['status'][] = ['standby', 'working', 'onDuty'];

export function AgentMenu({
  agent,
  actions,
  align = 'end',
}: {
  agent: Agent;
  actions: AgentActions;
  align?: 'start' | 'end';
}) {
  const t = useT();
  const items: (MenuItemSpec | 'separator')[] = [
    {
      id: 'open',
      label: t('agents.menu.open'),
      icon: 'i-arrow-right',
      onSelect: () => actions.open(agent),
    },
    'separator',
  ];

  if (agent.status === 'error') {
    items.push({
      id: 'recover',
      label: t('agents.recover.action'),
      icon: 'i-refresh',
      onSelect: () => actions.recover(agent),
    });
  } else if (agent.status === 'paused') {
    items.push(
      { id: 'resume', label: t('common.resume'), icon: 'i-refresh', onSelect: () => actions.resume(agent) },
      { id: 'stop', label: t('common.stop'), icon: 'i-stop', onSelect: () => actions.stop(agent) },
    );
  } else if (agent.status === 'disabled') {
    items.push({
      id: 'enable',
      label: t('common.enable'),
      icon: 'i-power',
      onSelect: () => actions.setEnabled(agent, true),
    });
  } else if (RUNNING.includes(agent.status)) {
    items.push(
      { id: 'pause', label: t('common.pause'), icon: 'i-pause', onSelect: () => actions.pause(agent) },
      { id: 'stop', label: t('common.stop'), icon: 'i-stop', onSelect: () => actions.stop(agent) },
      { id: 'disable', label: t('common.disable'), icon: 'i-power', onSelect: () => actions.setEnabled(agent, false) },
    );
  }

  items.push(
    'separator',
    { id: 'duplicate', label: t('agents.menu.duplicate'), icon: 'i-copy', onSelect: () => actions.duplicate(agent) },
    { id: 'settings', label: t('agents.menu.details'), icon: 'i-settings', onSelect: () => actions.settings(agent) },
    'separator',
    { id: 'delete', label: t('common.delete'), icon: 'i-trash', danger: true, onSelect: () => actions.remove(agent) },
  );

  return <Dropdown items={items} align={align} label={t('agents.menu.label')} />;
}
