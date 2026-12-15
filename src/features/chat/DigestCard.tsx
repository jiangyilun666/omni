/**
 * Structured rendering of the assistant's "今日简报 / work briefing" answer.
 *
 * The plain text in the message is still what Copy stores; the card shows the same
 * facts (rows + suggestion) read live from store state so numbers cannot drift.
 */
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { buildDigest, type DigestAction } from '../../core/chat/digest';
import { Icon } from '../../design/Icon';

export function DigestCard() {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  const t = useT();
  const data = buildDigest(state, t);

  const runAction = (action: DigestAction) => {
    switch (action.kind) {
      case 'approvals':
        store.setUi({ chatPanel: 'approvals', params: action.ref ? { id: action.ref } : {} });
        break;
      case 'tasks':
        store.setUi({ chatPanel: 'tasks', params: {} });
        break;
      case 'task':
        if (action.ref) store.setUi({ selectedTaskId: action.ref, chatPanel: `task:${action.ref}`, params: { id: action.ref } });
        break;
      case 'credentials':
        store.setUi({ chatPanel: 'credentials', params: {} });
        break;
      case 'backup':
        store.setUi({ settingsSection: 'backup', chatPanel: 'settings:backup', params: {} });
        break;
    }
  };
  return (
    <div className="digest" role="group" aria-label={t('chat.digest.aria')}>
      <div className="digest__head">
        <span className="digest__badge">
          <Icon name="i-sparkle" size={13} />
        </span>
        <span className="digest__title">{data.title}</span>
      </div>
      <dl className="digest__rows">
        {data.rows.map((row) => (
          <div className="digest__row" key={row.id}>
            <span className={`digest__dot digest__dot--${row.tone}`} aria-hidden />
            <dt className="digest__label">{t(row.labelKey)}</dt>
            <dd className="digest__value">{row.value}</dd>
            {row.action ? (
              <button type="button" className="digest__action" onClick={() => runAction(row.action!)}>
                {t(row.action.labelKey)}
                <Icon name="i-arrow-right" size={11} />
              </button>
            ) : null}
          </div>
        ))}
      </dl>
      {data.next ? (
        <div className="digest__next">
          <Icon name="i-arrow-right" size={12} />
          <span className="digest__next-label">{t('chat.digest.label.next')}</span>
          <span>{data.next}</span>
        </div>
      ) : null}
    </div>
  );
}
