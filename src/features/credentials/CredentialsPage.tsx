/**
 * Credentials (§6.10).
 *
 * The page is built around one promise the product makes: there is never a
 * password field. Everything here is scoped, sealed, revocable and visible.
 */
import { useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useAppState, useStore } from '../../app/store-context';
import { useI18n, useT } from '../../core/i18n';
import type { Credential } from '../../core/types';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  SectionHeader,
  Skeleton,
  useToast,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { CredentialDetail } from './CredentialDetail';
import { ConnectWizard } from './ConnectWizard';
import { scopeLabelKey } from './services';
import { useHydrated } from './useHydrated';
import './strings';
import './credentials.css';

const DAY = 24 * 60 * 60 * 1000;

const STATUS_TONE: Record<Credential['status'], 'success' | 'warn' | 'danger' | 'neutral'> = {
  active: 'success',
  expiring: 'warn',
  expired: 'danger',
  revoked: 'neutral',
};

const STATUS_ICON = {
  active: 'i-check',
  expiring: 'i-clock',
  expired: 'i-alert',
  revoked: 'i-minus',
} as const;

/** Status is never colour-only: badge + icon + text, plus a title with the reason. */
function StatusBadge({ status }: { status: Credential['status'] }) {
  const t = useT();
  return (
    <Badge tone={STATUS_TONE[status]} title={t(`cred.status.${status}Hint`)}>
      <Icon name={STATUS_ICON[status]} size={11} />
      {t(`cred.status.${status}`)}
    </Badge>
  );
}

export default function CredentialsPage() {
  const t = useT();
  const { formatRelative } = useI18n();
  const store = useStore();
  const toast = useToast();
  const credentials = useAppState((state) => state.credentials);
  const agents = useAppState((state) => state.agents);
  const settings = useAppState((state) => state.settings);
  const hydrated = useHydrated();

  const [wizardOpen, setWizardOpen] = useState(false);
  const [detail, setDetail] = useState<{ id: string; intent: 'manage' | 'revoke' } | null>(null);
  const [dismissedRotation, setDismissedRotation] = useState<string[]>([]);

  const stats = useMemo(() => {
    const connected = credentials.filter((entry) => entry.status === 'active' || entry.status === 'expiring').length;
    const expiring = credentials.filter(
      (entry) =>
        entry.status === 'expiring' ||
        (entry.status === 'active' && entry.expiresAt - Date.now() <= 7 * DAY),
    ).length;
    const employees = new Set(credentials.flatMap((entry) => entry.authorizedAgents)).size;
    return { connected, expiring, employees };
  }, [credentials]);

  const failedRotations = credentials.filter(
    (entry) => entry.rotationFailed && !dismissedRotation.includes(entry.id),
  );

  return (
    <div className="page">
      <SectionHeader
        level={1}
        title={t('cred.title')}
        description={t('cred.desc')}
        actions={
          <Button variant="primary" icon="i-plus" onClick={() => setWizardOpen(true)}>
            {t('cred.connect')}
          </Button>
        }
      />

      <Card padded className="mb-4">
        <div className="cred-stats">
          <Stat label={t('cred.overview.connected')} value={stats.connected} icon="i-shield" />
          <Stat label={t('cred.overview.expiring')} value={stats.expiring} icon="i-clock" warn={stats.expiring > 0} />
          <Stat label={t('cred.overview.employees')} value={stats.employees} icon="i-users" />
        </div>
        <div className="cred-seal">
          <Icon name="i-lock" size={15} />
          <span>{t('cred.overview.sealed')}</span>
        </div>
        <div className="cred-vault">
          <div className="row row-gap-2">
            <span className="fs-sm fw-500">{t('cred.overview.vaultMode')}</span>
            <Badge tone="accent">
              <Icon name="i-key" size={11} />
              {settings.vaultMode === 'device' ? t('cred.overview.vaultDevice') : t('cred.overview.vaultPassphrase')}
            </Badge>
          </div>
          <p className="field__hint">{t('cred.overview.deviceNote')}</p>
          {settings.vaultMode === 'passphrase' ? (
            <p className="field__hint">{t('cred.overview.passphraseNote')}</p>
          ) : null}
          <p className="field__hint">{t('cred.overview.auditNote')}</p>
        </div>
      </Card>

      <Alert tone="info" title={t('cred.noPassword.title')} icon="i-lock">
        {t('cred.noPassword.body')}
      </Alert>

      {failedRotations.map((entry) => (
        <div key={entry.id} className="mt-3">
          <Alert
            tone="danger"
            title={t('cred.error.rotationTitle')}
            action={
              <div className="row row-gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon="i-refresh"
                  onClick={() => {
                    store.rotateToken(entry.id);
                    toast.push({ message: t('cred.toast.rotated'), tone: 'success' });
                  }}
                >
                  {t('cred.error.retry')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDismissedRotation((current) => [...current, entry.id])}>
                  {t('cred.error.dismiss')}
                </Button>
              </div>
            }
          >
            {t('cred.error.rotationBody', { name: entry.name })}
          </Alert>
        </div>
      ))}

      <div className="mt-5">
        {!hydrated ? (
          <Card padded>
            <div className="stack row-gap-3" role="status" aria-busy="true" aria-label={t('cred.loading')}>
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="row row-gap-4">
                  <Skeleton width={28} height={28} />
                  <Skeleton width="22%" />
                  <Skeleton width="18%" />
                  <Skeleton width="14%" />
                  <Skeleton width="10%" />
                </div>
              ))}
            </div>
          </Card>
        ) : credentials.length === 0 ? (
          <Card padded>
            <EmptyState
              icon="i-key"
              title={t('cred.empty.title')}
              description={t('cred.empty.desc')}
              action={
                <Button variant="primary" icon="i-plus" onClick={() => setWizardOpen(true)}>
                  {t('cred.empty.action')}
                </Button>
              }
            />
          </Card>
        ) : (
          <Card>
            <div className="cred-table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('cred.col.service')}</th>
                    <th scope="col">{t('cred.col.employees')}</th>
                    <th scope="col">{t('cred.col.scope')}</th>
                    <th scope="col">{t('cred.col.status')}</th>
                    <th scope="col">{t('cred.col.type')}</th>
                    <th scope="col">{t('cred.col.lastUsed')}</th>
                    <th scope="col">{t('cred.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {credentials.map((credential) => {
                    const employees = credential.authorizedAgents
                      .map((agentId) => agents.find((agent) => agent.id === agentId))
                      .filter((agent) => agent !== undefined);
                    const firstScopes = credential.scope.slice(0, 2);
                    const rest = credential.scope.length - firstScopes.length;
                    return (
                      <tr key={credential.id}>
                        <td>
                          <div className="row row-gap-2">
                            <span className="cred-service-icon" aria-hidden>
                              <Icon name="i-key" size={13} />
                            </span>
                            <div className="stack">
                              <span className="fw-500">{credential.name}</span>
                              <span className="row row-gap-2">
                                <span className="subtle fs-tag">{(() => { const key = `service.${credential.service}`; const v = t(key); return v !== key ? v : credential.service; })()}</span>
                                {credential.demo ? <Badge tone="warn">{t('cred.demo.badge')}</Badge> : null}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          {employees.length === 0 ? (
                            <span className="subtle fs-xs">—</span>
                          ) : (
                            <div className="cred-avatars" title={employees.map((agent) => agent.name).join(', ')}>
                              {employees.slice(0, 4).map((agent) => (
                                <Avatar key={agent.id} name={agent.name} size={22} />
                              ))}
                              {employees.length > 4 ? (
                                <span className="cred-avatars__more tabular">+{employees.length - 4}</span>
                              ) : null}
                              <span className="subtle fs-tag">{employees.length}</span>
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="cred-scopes-cell">
                            {firstScopes.map((scope) => {
                              const labelKey = scopeLabelKey(scope);
                              return (
                                <span key={scope} className="tag mono" title={labelKey ? t(labelKey) : scope}>
                                  {scope}
                                </span>
                              );
                            })}
                            {rest > 0 ? <span className="subtle fs-tag">{t('cred.scopeMore', { n: rest })}</span> : null}
                            {credential.scope.length === 0 ? <span className="subtle fs-xs">{t('common.none')}</span> : null}
                          </div>
                        </td>
                        <td>
                          <StatusBadge status={credential.status} />
                        </td>
                        <td>
                          <span className="fs-xs muted">{seedLabel(credential.credentialType, t)}</span>
                        </td>
                        <td>
                          <span className="fs-xs subtle">
                            {credential.lastUsedAt ? formatRelative(credential.lastUsedAt) : t('cred.neverUsed')}
                          </span>
                        </td>
                        <td>
                          <div className="cred-row-actions">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setDetail({ id: credential.id, intent: 'manage' })}
                            >
                              {t('cred.actions.manage')}
                            </Button>
                            <IconButton
                              icon="i-trash"
                              tone="danger"
                              label={t('cred.actions.revoke')}
                              onClick={() => setDetail({ id: credential.id, intent: 'revoke' })}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      <ConnectWizard open={wizardOpen} onClose={() => setWizardOpen(false)} />
      <CredentialDetail
        credentialId={detail?.id ?? null}
        intent={detail?.intent ?? 'manage'}
        onClose={() => setDetail(null)}
      />
    </div>
  );
}

function Stat({
  label,
  value,
  icon,
  warn,
}: {
  label: string;
  value: number;
  icon: 'i-shield' | 'i-clock' | 'i-users';
  warn?: boolean;
}) {
  return (
    <div className="cred-stat">
      <span className={`cred-stat__icon${warn ? ' cred-stat__icon--warn' : ''}`} aria-hidden>
        <Icon name={icon} size={15} />
      </span>
      <div className="stack">
        <span className="cred-stat__value tabular">{value}</span>
        <span className="cred-stat__label">{label}</span>
      </div>
    </div>
  );
}
