import { useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useI18n, useT } from '../../core/i18n';
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  Modal,
  SearchInput,
  SectionHeader,
  Segmented,
  Tooltip,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';

export function HistoryPage() {
  const store = useStore();
  const t = useT();
  const { formatRelative } = useI18n();
  const sessions = useAppState((state) => state.sessions);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      [...sessions]
        .filter((session) => (scope === 'active' ? !session.archived : session.archived))
        .filter((session) => seedLabel(session.title, t).toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions, query, scope, t],
  );

  return (
    <div className="page page--narrow">
      <SectionHeader
        title={t('history.title')}
        description={t('history.desc')}
        actions={
          <Button variant="primary" icon="i-plus" onClick={() => store.newSession()}>
            {t('nav.newChat')}
          </Button>
        }
      />

      <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <div className="grow" style={{ minWidth: 220 }}>
          <SearchInput value={query} onChange={setQuery} ariaLabel={t('history.searchPlaceholder')} placeholder={t('history.searchPlaceholder')} />
        </div>
        <Segmented
          ariaLabel={t('history.archived')}
          value={scope}
          onChange={setScope}
          options={[
            { value: 'active', label: t('common.all') },
            { value: 'archived', label: t('history.archived') },
          ]}
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon="i-history"
          title={t('history.empty')}
          description={t('history.emptyDesc')}
          action={
            <Button variant="primary" icon="i-chat" onClick={() => store.newSession()}>
              {t('nav.newChat')}
            </Button>
          }
        />
      ) : (
        <div className="list">
          {filtered.map((session) => {
            const count = store.state.messages.filter((message) => message.sessionId === session.id).length;
            return (
              <div className="card" key={session.id} style={{ padding: 0 }}>
                <div className="list-row" style={{ padding: '10px 12px' }}>
                  <button
                    type="button"
                    className="grow row"
                    style={{ gap: 10, textAlign: 'left', background: 'none' }}
                    onClick={() => store.selectSession(session.id)}
                  >
                    <span className="empty__icon" style={{ width: 30, height: 30, borderRadius: 8, marginBottom: 0 }}>
                      <Icon name="i-chat" size={14} />
                    </span>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="row" style={{ gap: 8 }}>
                        <span className="fw-500 truncate">{seedLabel(session.title, t)}</span>
                        <Badge tone={session.source === 'mini' ? 'accent' : 'neutral'}>
                          {session.source === 'mini' ? t('history.source.mini') : t('history.source.main')}
                        </Badge>
                        {session.archived ? <Badge tone="warn">{t('history.archived')}</Badge> : null}
                      </span>
                      <span className="fs-tag text-3">
                        {formatRelative(session.updatedAt)} · {t('common.items', { n: count })}
                      </span>
                    </span>
                  </button>
                  <div className="row" style={{ gap: 1 }}>
                    <Tooltip label={t('common.rename')}>
                      <IconButton
                        icon="i-edit"
                        label={t('common.rename')}
                        size="sm"
                        onClick={() => {
                          setRenaming(session.id);
                          setRenameValue(seedLabel(session.title, t));
                        }}
                      />
                    </Tooltip>
                    <Tooltip label={session.archived ? t('common.unarchive') : t('common.archive')}>
                      <IconButton
                        icon="i-archive"
                        label={session.archived ? t('common.unarchive') : t('common.archive')}
                        size="sm"
                        onClick={() => store.archiveSession(session.id, !session.archived)}
                      />
                    </Tooltip>
                    <Tooltip label={t('common.delete')}>
                      <IconButton icon="i-trash" label={t('common.delete')} size="sm" tone="danger" onClick={() => setDeleting(session.id)} />
                    </Tooltip>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(renaming)}
        onClose={() => setRenaming(null)}
        title={t('history.renameTitle')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (renaming) store.renameSession(renaming, renameValue);
                setRenaming(null);
              }}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">{t('history.renameLabel')}</span>
          <Input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} autoFocus />
        </label>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={t('history.deleteTitle')}
        description={t('history.deleteBody')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              icon="i-trash"
              onClick={() => {
                if (deleting) store.deleteSession(deleting);
                setDeleting(null);
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      />
    </div>
  );
}
