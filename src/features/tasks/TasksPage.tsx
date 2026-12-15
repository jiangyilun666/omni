/**
 * Tasks — the history of everything an employee ran (§6.3).
 *
 * The list is read-only; every mutation lives on the detail page so a stray
 * click can never cancel someone else's job. Filters are local UI state (they
 * are not part of the workspace), while navigation goes through the store.
 */
import { useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  RiskChip,
  SearchInput,
  SectionHeader,
  Select,
  Skeleton,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useI18n, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { taskStatuses } from '../../core/machines/task';
import type { Task, TaskStatus } from '../../core/types';
import { formatDuration } from '../../lib/format';
import { isArchived, taskStatusTone, useInitialLoading } from './shared';
import './tasks.css';
import './strings';

type StatusFilter = TaskStatus | 'all';

function serviceList(task: Task): string[] {
  const seen = new Set<string>();
  for (const step of task.steps) seen.add(step.service);
  return [...seen];
}

export default function TasksPage() {
  const t = useT();
  const { locale, formatDate, formatRelative } = useI18n();
  const store = useStore();
  const allTasks = useAppState((state) => state.tasks);
  const agents = useAppState((state) => state.agents);
  const verdictOk = useAppState((state) => state.auditVerdict.ok);
  const loading = useInitialLoading();

  const [status, setStatus] = useState<StatusFilter>('all');
  const [employee, setEmployee] = useState('all');
  const [query, setQuery] = useState('');

  const tasks = useMemo(() => allTasks.filter((task) => !isArchived(task)), [allTasks]);

  const agentName = (agentId: string): string =>
    agents.find((agent) => agent.id === agentId)?.name ?? t('common.unknown');

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of tasks) map.set(task.status, (map.get(task.status) ?? 0) + 1);
    return map;
  }, [tasks]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks.filter((task) => {
      if (status !== 'all' && task.status !== status) return false;
      if (employee !== 'all' && task.agentId !== employee) return false;
      if (!needle) return true;
      const haystack = [
        task.title,
        task.prompt,
        task.id,
        agentName(task.agentId),
        ...task.steps.map((step) => step.tool),
        ...task.steps.map((step) => step.service),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
    // agentName depends on `agents` and `t`, both listed above.
  }, [tasks, status, employee, query, agents, t]);

  const filtersActive = status !== 'all' || employee !== 'all' || query.trim().length > 0;
  const clearFilters = () => {
    setStatus('all');
    setEmployee('all');
    setQuery('');
  };

  return (
    <div className="page page--wide">
      <SectionHeader
        level={1}
        title={t('tasks.title')}
        description={t('tasks.desc')}
        actions={
          <Button variant="primary" icon="i-plus" onClick={() => store.navigate('chat')}>
            {t('tasks.start')}
          </Button>
        }
      />

      <Card padded className="task-filters">
        <div className="chip-scroll" role="group" aria-label={t('tasks.col.status')}>
          <button
            type="button"
            className={`chip${status === 'all' ? ' chip--selected' : ''}`}
            aria-pressed={status === 'all'}
            onClick={() => setStatus('all')}
          >
            {t('common.all')}
            <span className="chip__count tabular">{tasks.length}</span>
          </button>
          {taskStatuses.map((statusId) => (
            <button
              key={statusId}
              type="button"
              className={`chip${status === statusId ? ' chip--selected' : ''}`}
              aria-pressed={status === statusId}
              onClick={() => setStatus(statusId)}
            >
              {t(`status.${statusId}`)}
              <span className="chip__count tabular">{counts.get(statusId) ?? 0}</span>
            </button>
          ))}
        </div>

        <div className="task-filters__row mt-3">
          <div className="task-filters__search">
            <SearchInput
              value={query}
              onChange={setQuery}
              ariaLabel={t('tasks.searchLabel')}
              placeholder={t('tasks.searchPlaceholder')}
            />
          </div>
          <Select
            value={employee}
            aria-label={t('tasks.filter.employee')}
            onChange={(event) => setEmployee(event.target.value)}
          >
            <option value="all">{t('tasks.filter.allEmployees')}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </Select>
          <span className="grow" />
          <span className="subtle fs-xs tabular" aria-live="polite">
            {t('tasks.results', { count: filtered.length })}
          </span>
        </div>
      </Card>

      {!verdictOk ? (
        <div className="mt-4">
          <Alert
            tone="danger"
            title={t('tasks.error.title')}
            action={
              <Button size="sm" icon="i-refresh" onClick={() => store.reloadAuditVerdict()}>
                {t('common.retry')}
              </Button>
            }
          >
            {t('tasks.error.desc')}
          </Alert>
        </div>
      ) : null}

      {loading ? (
        <Card className="mt-4 task-table-card" padded>
          <div className="stack" style={{ gap: 'var(--sp-3)' }} aria-label={t('common.loading')} role="status">
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className="row" style={{ gap: 'var(--sp-3)' }}>
                <Skeleton width={28} height={28} />
                <Skeleton width={`${18 + row * 3}%`} height={12} />
                <span className="grow" />
                <Skeleton width={64} height={12} />
                <Skeleton width={78} height={12} />
              </div>
            ))}
          </div>
        </Card>
      ) : tasks.length === 0 ? (
        <Card className="mt-4">
          <EmptyState
            icon="i-task"
            title={t('tasks.empty.title')}
            description={t('tasks.empty.desc')}
            action={
              <Button variant="primary" icon="i-chat" onClick={() => store.navigate('chat')}>
                {t('tasks.empty.action')}
              </Button>
            }
          />
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="mt-4">
          <EmptyState
            icon="i-filter"
            title={t('tasks.noResults.title')}
            description={
              <>
                {query.trim() ? <span>{t('tasks.noResults.query', { query: query.trim() })} </span> : null}
                {t('tasks.noResults.desc')}
              </>
            }
            action={
              filtersActive ? (
                <Button variant="secondary" icon="i-refresh" onClick={clearFilters}>
                  {t('tasks.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card className="mt-4 task-table-card">
          <div className="table-wrap">
            <table className="table" aria-label={t('tasks.viewLabel')}>
              <thead>
                <tr>
                  <th scope="col">{t('tasks.col.employee')}</th>
                  <th scope="col">{t('tasks.col.task')}</th>
                  <th scope="col">{t('tasks.col.service')}</th>
                  <th scope="col">{t('tasks.col.risk')}</th>
                  <th scope="col">{t('tasks.col.status')}</th>
                  <th scope="col">{t('tasks.col.duration')}</th>
                  <th scope="col">{t('tasks.col.created')}</th>
                  <th scope="col">
                    <span className="sr-only">{t('common.view')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((task) => {
                  const agent = agents.find((entry) => entry.id === task.agentId);
                  const services = serviceList(task);
                  const open = () => store.navigate('task', { id: task.id });
                  return (
                    <tr
                      key={task.id}
                      className="task-row"
                      tabIndex={0}
                      aria-label={t('tasks.openRow', { title: seedLabel(task.title, t) })}
                      onClick={open}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          open();
                        }
                      }}
                    >
                      <td>
                        <span className="row" style={{ gap: 'var(--sp-2)' }}>
                          <Avatar name={agent?.name ?? '?'} size={28} />
                          <span className="fs-sm truncate">{agent?.name ?? t('common.unknown')}</span>
                        </span>
                      </td>
                      <td className="task-row__task">
                        <span className="stack">
                          <span className="fw-500 truncate">{seedLabel(task.title, t)}</span>
                          <span className="fs-xs subtle truncate">{task.prompt}</span>
                        </span>
                      </td>
                      <td>
                        <span className="row wrap" style={{ gap: 'var(--sp-1)' }}>
                          {services.map((service) => (
                            <span className="tag" key={service}>
                              {service}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td>
                        <RiskChip level={task.riskLevel} lang={locale} />
                      </td>
                      <td>
                        <Badge tone={taskStatusTone(task.status)}>{t(`status.${task.status}`)}</Badge>
                      </td>
                      <td className="tabular fs-xs nowrap">
                        {formatDuration(task.updatedAt - task.createdAt, locale)}
                      </td>
                      <td className="fs-xs nowrap" title={formatDate(task.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}>
                        {formatRelative(task.createdAt)}
                      </td>
                      <td>
                        <span className="task-row__chevron" aria-hidden>
                          <Icon name="i-chevron-right" size={15} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <p className="subtle fs-xs mt-3">{t('tasks.archivedNote')}</p>
    </div>
  );
}
