/**
 * Handoff chain — the ordered employees that held this task (§6.3).
 * Rendered as chips joined by `i-arrow-right`, never as a bare breadcrumb string.
 */
import { Avatar } from '../../design/ui';
import { agentRoleLabel } from '../../core/i18n/seed';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import './tasks.css';
import './strings';

export function HandoffChain({ chain }: { chain: readonly string[] }) {
  const t = useT();
  const store = useStore();

  if (chain.length === 0) {
    return <p className="subtle fs-sm">{t('task.detail.handoffEmpty')}</p>;
  }

  return (
    <ol className="handoff" aria-label={t('task.detail.handoff')}>
      {chain.map((agentId, index) => {
        const agent = store.agent(agentId);
        const name = agent?.name ?? t('common.unknown');
        return (
          <li className="handoff__item" key={`${agentId}-${index}`}>
            {index > 0 ? (
              <span className="handoff__arrow" aria-hidden>
                <Icon name="i-arrow-right" size={14} />
              </span>
            ) : null}
            <span className="handoff__chip">
              <Avatar name={name} size={22} />
              <span className="fs-sm fw-500">{name}</span>
              {agent ? <span className="fs-tag subtle">{agentRoleLabel(agent, t)}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
