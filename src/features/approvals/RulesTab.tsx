/**
 * Rules tab — the auto-approval rules table.
 *
 * The table never decides what is safe: each row asks the policy kernel
 * (`ruleForbiddenReason`) whether the rule may still auto-approve at all, so a
 * rule that was legal last month but is not legal now is surfaced instead of
 * silently ignored.
 */
import { useState } from 'react';
import type { ApprovalRule } from '../../core/types';
import { useSnapshot, useStore } from '../../app/store-context';
import { useI18n, useT } from '../../core/i18n';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Modal,
  SectionHeader,
  Skeleton,
  Switch,
  useToast,
} from '../../design/ui';
import { CreateRuleWizard } from './CreateRuleWizard';
import { actionLabel, ruleBlockedReason, serviceLabel, useSimulatedLoad } from './shared';

const DAY_MS = 24 * 60 * 60 * 1000;

interface RuleRow {
  rule: ApprovalRule;
  agentName: string;
  blockedKey: string | null;
}

export function RulesTab() {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();
  const state = useSnapshot();
  const loading = useSimulatedLoad();

  const [wizardOpen, setWizardOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ApprovalRule | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  // Recomputed on every render on purpose: the store mutates a single stable
  // object, so a memo keyed on `state` silently freezes the list the moment a new
  // item arrives (found by comparing the tab badge with the row count). `retryToken`
  // still forces the rebuild path through its setState.
  const projection = (() => {
    try {
      const rows: RuleRow[] = state.approvalRules.map((rule) => ({
        rule,
        agentName: state.agents.find((agent) => agent.id === rule.agentId)?.name ?? rule.agentId,
        blockedKey: ruleBlockedReason(rule.agentId, rule.service, rule.action),
      }));
      return { ok: true as const, rows };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  })();

  if (loading) {
    return (
      <Card padded aria-busy="true">
        <span className="sr-only">{t('rule.loading')}</span>
        <Skeleton width="35%" height={14} />
        <div className="mt-4">
          <Skeleton width="100%" height={120} />
        </div>
      </Card>
    );
  }

  if (!projection.ok) {
    return (
      <Card padded>
        <Alert
          tone="danger"
          title={t('appr.error.title')}
          action={
            <Button
              size="sm"
              variant="secondary"
              icon="i-refresh"
              onClick={() => setRetryToken((token) => token + 1)}
            >
              {t('common.retry')}
            </Button>
          }
        >
          {t('appr.error.body')}
          <div className="mono mt-1">{projection.message}</div>
        </Alert>
      </Card>
    );
  }

  const rows = projection.rows;
  const now = Date.now();
  const blockedCount = rows.filter((row) => row.blockedKey !== null).length;

  return (
    <>
      <SectionHeader
        title={t('rule.title')}
        description={t('rule.desc')}
        actions={
          <Button variant="primary" icon="i-plus" onClick={() => setWizardOpen(true)}>
            {t('rule.new')}
          </Button>
        }
      />

      <div className="appr-toolbar">
        <span className="appr-toolbar__count">{t('rule.count', { n: rows.length })}</span>
        <div className="grow" />
        <span className="fs-xs subtle">{t('rule.hint')}</span>
      </div>

      {blockedCount > 0 ? (
        <div className="mb-3">
          <Alert tone="warn" title={t('rule.blocked.title')}>
            {t('rule.legacyNote')}
          </Alert>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <Card padded>
          <EmptyState
            icon="i-shield"
            title={t('rule.empty.title')}
            description={t('rule.empty.body')}
            action={
              <Button variant="secondary" icon="i-plus" onClick={() => setWizardOpen(true)}>
                {t('rule.empty.action')}
              </Button>
            }
          />
        </Card>
      ) : (
        <Card>
          <div className="appr-tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('rule.col.employee')}</th>
                  <th scope="col">{t('rule.col.service')}</th>
                  <th scope="col">{t('rule.col.action')}</th>
                  <th scope="col">{t('rule.col.params')}</th>
                  <th scope="col">{t('rule.col.expiry')}</th>
                  <th scope="col">{t('rule.col.enabled')}</th>
                  <th scope="col">{t('rule.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ rule, agentName, blockedKey }) => {
                  const expired = rule.expiresAt <= now;
                  const daysLeft = Math.max(1, Math.ceil((rule.expiresAt - now) / DAY_MS));
                  return (
                    <tr key={rule.id}>
                      <td>
                        <span className="row" style={{ gap: 'var(--sp-2)' }}>
                          <Avatar name={agentName} size={22} />
                          <span className="truncate">{agentName}</span>
                        </span>
                      </td>
                      <td>{serviceLabel(rule.service, t)}</td>
                      <td>
                        <div className="stack">
                          <span>{actionLabel(rule.action, t)}</span>
                          <span className="mono subtle">{rule.action}</span>
                          {blockedKey ? (
                            <Badge tone="warn" title={t(blockedKey)}>
                              {t('rule.blocked.title')}
                            </Badge>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        {rule.paramsPattern.length === 0 ? (
                          <span className="subtle fs-xs">{t('rule.paramEmpty')}</span>
                        ) : (
                          <div className="stack" style={{ gap: 2 }}>
                            {rule.paramsPattern.map((entry) => (
                              <div key={entry.key} className="appr-allowed">
                                <span className="mono">{entry.key}</span>
                                <span className="subtle" aria-hidden>
                                  {' ∈ '}
                                </span>
                                <span className="mono">
                                  {entry.allowed.includes('*')
                                    ? t('rule.paramAny')
                                    : `{${entry.allowed.join(', ')}}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="stack">
                          <span className={expired ? 'danger-text' : 'nowrap'}>
                            {expired ? t('rule.expiry.expired') : t('rule.expiry.inDays', { n: daysLeft })}
                          </span>
                          <span className="subtle fs-xs tabular">
                            {formatDate(rule.expiresAt, { dateStyle: 'medium' })}
                          </span>
                        </div>
                      </td>
                      <td>
                        <Switch
                          checked={rule.enabled}
                          onChange={(next) => {
                            store.toggleRule(rule.id, next);
                            toast.push({
                              message: next ? t('rule.toast.enabled') : t('rule.toast.disabled'),
                              tone: next ? 'success' : 'neutral',
                            });
                          }}
                          label={
                            <span className="sr-only">
                              {t('rule.toggle', {
                                action: actionLabel(rule.action, t),
                                employee: agentName,
                              })}
                            </span>
                          }
                        />
                      </td>
                      <td>
                        <IconButton
                          icon="i-trash"
                          tone="danger"
                          size="sm"
                          label={t('rule.delete.label', { action: actionLabel(rule.action, t) })}
                          onClick={() => setPendingDelete(rule)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <CreateRuleWizard open={wizardOpen} onClose={() => setWizardOpen(false)} />

      <Modal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        size="sm"
        title={t('rule.delete.title')}
        description={t('rule.delete.body')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingDelete(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              icon="i-trash"
              onClick={() => {
                if (!pendingDelete) return;
                store.deleteRule(pendingDelete.id);
                toast.push({ message: t('rule.toast.deleted'), tone: 'success' });
                setPendingDelete(null);
              }}
            >
              {t('rule.delete.confirm')}
            </Button>
          </>
        }
      />
    </>
  );
}
