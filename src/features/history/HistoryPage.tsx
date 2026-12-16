import { useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useI18n, useT } from '../../core/i18n';
import type { BatchExportFormat } from '../../core/chat/export';
import { searchSessions } from '../../core/chat/session-search';
import type { Session } from '../../core/types';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  Modal,
  SearchInput,
  SectionHeader,
  Segmented,
  Tooltip,
  useToast,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';
import { exportSessions } from '../chat/export-action';
import './strings';

export function HistoryPage() {
  const store = useStore();
  const t = useT();
  const toast = useToast();
  const { formatRelative } = useI18n();
  const sessions = useAppState((state) => state.sessions);
  const messages = useAppState((state) => state.messages);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [format, setFormat] = useState<BatchExportFormat>('markdown');
  const [exporting, setExporting] = useState(false);

  const trimmedQuery = query.trim();

  const searchResults = useMemo(() => {
    if (!trimmedQuery) return null;
    return searchSessions(sessions, messages, trimmedQuery, {
      titleFor: (session) => seedLabel(session.title, t),
    });
  }, [sessions, messages, trimmedQuery, t]);

  const resultBySession = useMemo(
    () => new Map((searchResults ?? []).map((result) => [result.sessionId, result] as const)),
    [searchResults],
  );

  const filtered = useMemo(() => {
    const inScope = (session: Session) => (scope === 'active' ? !session.archived : session.archived);
    const matchingIds = searchResults ? new Set(searchResults.map((result) => result.sessionId)) : null;
    return [...sessions]
      .filter((session) => inScope(session) && (matchingIds ? matchingIds.has(session.id) : true))
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }, [sessions, scope, searchResults]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allFilteredSelected = filtered.length > 0 && filtered.every((session) => selectedSet.has(session.id));

  const toggleSelected = (sessionId: string, checked: boolean) => {
    setSelectedIds((previous) => {
      if (checked) return previous.includes(sessionId) ? previous : [...previous, sessionId];
      return previous.filter((id) => id !== sessionId);
    });
  };

  const selectAllFiltered = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      for (const session of filtered) next.add(session.id);
      return [...next];
    });
  };

  const runExport = async () => {
    if (selectedIds.length === 0) return;
    setExporting(true);
    try {
      const result = await exportSessions(store, selectedIds, format);
      if (result.ok) {
        toast.push({
          message: result.path
            ? t('history.exportSaved', { path: result.path })
            : t('history.exportDone', { file: result.file ?? '' }),
          tone: 'success',
        });
      } else if (result.canceled) {
        toast.push({ message: t('history.exportCanceled'), tone: 'neutral' });
      } else {
        toast.push({ message: t('history.exportFailed'), tone: 'danger' });
      }
    } finally {
      setExporting(false);
    }
  };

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

      {filtered.length > 0 ? (
        <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="fs-tag text-2" aria-live="polite">
            {t('history.selectedCount', { n: selectedIds.length })}
          </span>
          <Button size="sm" variant="ghost" onClick={selectAllFiltered} disabled={allFilteredSelected}>
            {t('history.selectAll')}
          </Button>
          {selectedIds.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds([])}>
              {t('history.clearSelection')}
            </Button>
          ) : null}
          <span className="grow" />
          <Segmented
            ariaLabel={t('history.exportFormat')}
            value={format}
            onChange={setFormat}
            options={[
              { value: 'markdown', label: t('history.exportMarkdown') },
              { value: 'json', label: t('history.exportJson') },
            ]}
          />
          <Button
            variant="primary"
            size="sm"
            icon="i-download"
            loading={exporting}
            disabled={selectedIds.length === 0}
            onClick={() => {
              void runExport();
            }}
          >
            {t('history.exportSelected')}
          </Button>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        trimmedQuery ? (
          <EmptyState
            icon="i-search"
            title={t('history.noMessageMatch', { query: trimmedQuery })}
            description={t('history.noMessageMatchDesc')}
            action={
              <Button variant="secondary" icon="i-x" onClick={() => setQuery('')}>
                {t('history.clearSearch')}
              </Button>
            }
          />
        ) : (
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
        )
      ) : (
        <div className="list">
          {filtered.map((session) => {
            const count = messages.filter((message) => message.sessionId === session.id).length;
            const title = seedLabel(session.title, t);
            const result = resultBySession.get(session.id);
            const messageMatches = result?.messageMatches ?? [];
            const firstMatch = messageMatches[0];
            return (
              <div className="card" key={session.id} style={{ padding: 0 }}>
                <div className="list-row" style={{ padding: '10px 12px' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }} onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={selectedSet.has(session.id)}
                      onChange={(checked) => toggleSelected(session.id, checked)}
                      label={<span className="sr-only">{t('history.select', { title })}</span>}
                    />
                  </span>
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
                        <span className="fw-500 truncate">{title}</span>
                        <Badge tone={session.source === 'mini' ? 'accent' : 'neutral'}>
                          {session.source === 'mini' ? t('history.source.mini') : t('history.source.main')}
                        </Badge>
                        {session.archived ? <Badge tone="warn">{t('history.archived')}</Badge> : null}
                      </span>
                      <span className="fs-tag text-3">
                        {formatRelative(session.updatedAt)} · {t('common.items', { n: count })}
                      </span>
                      {firstMatch ? (
                        <span className="fs-tag text-3 truncate" style={{ display: 'block' }} title={firstMatch.snippet}>
                          {t('history.messageMatches', { count: messageMatches.length })} ·{' '}
                          {t('history.matchSnippet', { snippet: firstMatch.snippet })}
                        </span>
                      ) : null}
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
                if (deleting) {
                  store.deleteSession(deleting);
                  setSelectedIds((previous) => previous.filter((id) => id !== deleting));
                }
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
