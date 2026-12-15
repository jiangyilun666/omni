import { useMemo, useState } from 'react';
import { useT } from '../../core/i18n';
import { EmptyState, SearchInput, SectionHeader } from '../../design/ui';
import { Icon, type IconId } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';

const GROUP_KEYS: Record<string, { key: string; icon: IconId }> = {
  session: { key: 'search.group.session', icon: 'i-chat' },
  agent: { key: 'search.group.agent', icon: 'i-users' },
  task: { key: 'search.group.task', icon: 'i-task' },
  skill: { key: 'search.group.skill', icon: 'i-package' },
  memory: { key: 'search.group.memory', icon: 'i-db' },
  flow: { key: 'search.group.flow', icon: 'i-zap' },
};

export function SearchPage() {
  const store = useStore();
  const t = useT();
  const query = useAppState((state) => state.ui.searchQuery);
  const results = useAppState(() => (query.trim() ? store.search(query) : []));

  const grouped = useMemo(() => {
    const map = new Map<string, typeof results>();
    for (const result of results) map.set(result.kind, [...(map.get(result.kind) ?? []), result]);
    return map;
  }, [results]);

  return (
    <div className="page page--narrow">
      <SectionHeader title={t('search.title')} description={t('search.desc')} />
      <div className="mb-4">
        <SearchInput
          value={query}
          onChange={(value) => store.setUi({ searchQuery: value })}
          ariaLabel={t('search.placeholder')}
          placeholder={t('search.placeholder')}
        />
      </div>

      {query.trim().length === 0 ? (
        <EmptyState icon="i-search" title={t('search.empty')} description={t('search.hint')} />
      ) : results.length === 0 ? (
        <EmptyState icon="i-search" title={t('search.noResults', { query: query.trim() })} description={t('search.hint')} />
      ) : (
        <div className="stack" style={{ gap: 20 }}>
          {[...grouped.entries()].map(([kind, entries]) => {
            const meta = GROUP_KEYS[kind];
            return (
              <section key={kind}>
                <div className="nav__grouplabel" style={{ padding: '0 0 6px' }}>
                  <Icon name={meta?.icon ?? 'i-search'} size={12} />
                  {t(meta?.key ?? 'search.group.action')}
                </div>
                <div className="list">
                  {entries.map((entry) => (
                    <button
                      key={`${entry.kind}-${entry.id}`}
                      type="button"
                      className="list-row"
                      onClick={() => {
                        const [route, id] = entry.route.replace(/^\//, '').split('/');
                        store.navigate(route ?? 'chat', id ? { id } : {});
                      }}
                    >
                      <span className="empty__icon" style={{ width: 28, height: 28, borderRadius: 8, marginBottom: 0 }}>
                        <Icon name={meta?.icon ?? 'i-search'} size={13} />
                      </span>
                      <span className="grow" style={{ minWidth: 0 }}>
                        <span className="truncate" style={{ display: 'block', fontSize: 'var(--fs-sm)' }}>
                          {entry.title}
                        </span>
                        <span className="fs-tag text-3">{entry.subtitle}</span>
                      </span>
                      <Icon name="i-arrow-right" size={14} />
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
