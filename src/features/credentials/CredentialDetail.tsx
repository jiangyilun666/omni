/**
 * Credential detail (§6.10) — tighten scope, rotate, inspect expiry, revoke.
 *
 * Scope removal is a *tightening* operation: it only ever removes ids, and the
 * copy warns that a provider without partial revocation may ask the user to
 * re-authorise. Revoking is the only destructive action and it is two-step with
 * the concrete impact listed first.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { agentRoleLabel } from '../../core/i18n/seed';
import { useAppState, useStore } from '../../app/store-context';
import { useI18n, useT } from '../../core/i18n';
import type { Credential } from '../../core/types';
import { Alert, Avatar, Badge, Button, IconButton, KeyValue, Modal, Segmented, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { scopeLabelKey, specForService } from './services';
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

export function CredentialDetail({
  credentialId,
  intent,
  onClose,
}: {
  credentialId: string | null;
  intent: 'manage' | 'revoke';
  onClose: () => void;
}) {
  const t = useT();
  const { formatDate, formatRelative } = useI18n();
  const store = useStore();
  const toast = useToast();
  const credentials = useAppState((state) => state.credentials);
  const agents = useAppState((state) => state.agents);
  const flows = useAppState((state) => state.flows);

  const credential = credentials.find((entry) => entry.id === credentialId) ?? null;
  const [draftScope, setDraftScope] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setDraftScope(credential?.scope ?? []);
    setConfirming(intent === 'revoke');
  }, [credentialId, intent, credential?.scope]);

  const affectedFlows = useMemo(() => {
    if (!credential) return [];
    return flows.filter(
      (flow) => flow.enabled && flow.actions.some((action) => action.connector === credential.service),
    );
  }, [flows, credential]);

  if (!credential) return null;

  const spec = specForService(credential.service);
  const daysLeft = Math.ceil((credential.expiresAt - Date.now()) / DAY);
  const employees = credential.authorizedAgents
    .map((agentId) => agents.find((agent) => agent.id === agentId))
    .filter((agent) => agent !== undefined);
  const scopeChanged = draftScope.length !== credential.scope.length || draftScope.some((scope) => !credential.scope.includes(scope));

  const revoke = () => {
    store.revokeCredential(credential.id);
    toast.push({ message: t('cred.toast.revoked', { name: credential.name }), tone: 'danger' });
    onClose();
  };

  const kvItems: { k: ReactNode; v: ReactNode }[] = [
    { k: t('cred.detail.type'), v: seedLabel(credential.credentialType, t) },
    {
      k: t('cred.detail.expiry'),
      v:
        credential.status === 'revoked'
          ? '—'
          : `${formatDate(credential.expiresAt)} · ${
              daysLeft >= 0 ? t('cred.detail.expiresIn', { days: daysLeft }) : t('cred.detail.expired')
            }`,
    },
    {
      k: t('cred.detail.lastUsed'),
      v: credential.lastUsedAt ? formatRelative(credential.lastUsedAt) : t('cred.neverUsed'),
    },
    {
      k: t('cred.detail.vaultRef'),
      v: (
        <span className="row row-gap-2 wrap">
          <span className="mono">{credential.tokenRef}</span>
          <span className="subtle fs-tag">{t('cred.detail.vaultRefHint')}</span>
        </span>
      ),
    },
  ];
  if (credential.baseUrl) {
    kvItems.splice(3, 0, { k: t('cred.detail.baseUrl'), v: <span className="mono">{credential.baseUrl}</span> });
  }

  const rotationOptions: { value: Credential['rotation']; label: string }[] = [
    { value: 'manual', label: t('cred.detail.rotationManual') },
    { value: 'auto30d', label: t('cred.detail.rotation30') },
    { value: 'auto90d', label: t('cred.detail.rotation90') },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cred.detail.title')}
      description={credential.name}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cred.detail.close')}
          </Button>
          {credential.status !== 'revoked' && !confirming ? (
            <Button variant="danger-ghost" icon="i-trash" onClick={() => setConfirming(true)}>
              {t('cred.detail.revoke')}
            </Button>
          ) : null}
          {confirming && credential.status !== 'revoked' ? (
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                {t('cred.detail.revokeBack')}
              </Button>
              <Button variant="danger" icon="i-trash" onClick={revoke}>
                {t('cred.detail.revokeConfirm')}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="stack row-gap-4">
        <div className="row row-gap-2 wrap">
          <Badge tone={STATUS_TONE[credential.status]}>
            <Icon name={STATUS_ICON[credential.status]} size={11} />
            {t(`cred.status.${credential.status}`)}
          </Badge>
          <Badge tone="neutral">
            {spec ? t(spec.nameKey) : credential.service}
          </Badge>
          {credential.demo ? <Badge tone="warn">{t('cred.demo.badge')}</Badge> : null}
          <span className="subtle fs-xs">{seedLabel(credential.credentialType, t)}</span>
        </div>

        {credential.demo ? <Alert tone="info">{t('cred.demo.hint')}</Alert> : null}
        {credential.status === 'revoked' ? <Alert tone="info">{t('cred.detail.revokedNote')}</Alert> : null}

        <KeyValue items={kvItems} />

        <section className="cred-section">
          <div className="cred-section__head">
            <span className="fs-sm fw-600">{t('cred.detail.rotation')}</span>
            <Button
              size="sm"
              variant="secondary"
              icon="i-refresh"
              disabled={credential.status === 'revoked'}
              onClick={() => {
                store.rotateToken(credential.id);
                toast.push({ message: t('cred.toast.rotated'), tone: 'success' });
              }}
            >
              {t('cred.detail.rotateNow')}
            </Button>
          </div>
          <Segmented
            options={rotationOptions}
            value={credential.rotation}
            ariaLabel={t('cred.detail.rotation')}
            onChange={(rotation) => {
              store.setCredentialRotation(credential.id, rotation);
              toast.push({ message: t('cred.toast.rotationSet'), tone: 'neutral' });
            }}
          />
          <p className="field__hint">{t('cred.detail.rotationHint')}</p>
        </section>

        <section className="cred-section">
          <div className="cred-section__head">
            <span className="fs-sm fw-600">{t('cred.detail.scopes')}</span>
            <span className="subtle fs-xs">{t('cred.scopeCount', { n: credential.scope.length })}</span>
          </div>
          <Alert tone="warn">{t('cred.detail.scopeWarning')}</Alert>
          <ul className="list mt-2">
            {credential.scope.map((scope) => {
              const labelKey = scopeLabelKey(scope);
              return (
                <li key={scope} className="cred-scope-row">
                  <span className="grow">
                    <span className="mono">{scope}</span>
                    <span className="field__hint" style={{ display: 'block' }}>
                      {labelKey ? t(labelKey) : t('cred.scope.unknown', { scope })}
                    </span>
                  </span>
                  <IconButton
                    icon="i-minus"
                    tone="danger"
                    label={t('cred.detail.removeScope', { scope })}
                    disabled={credential.status === 'revoked'}
                    onClick={() => setDraftScope((current) => current.filter((entry) => entry !== scope))}
                  />
                </li>
              );
            })}
          </ul>

          {draftScope.length === 0 ? <Alert tone="danger">{t('cred.detail.noScopes')}</Alert> : null}

          {draftScope.length !== credential.scope.length ? (
            <div className="stack row-gap-2 mt-2">
              <span className="fs-xs subtle">{t('cred.detail.scopes')}</span>
              <div className="wrap row row-gap-2">
                {draftScope.length === 0 ? (
                  <span className="fs-xs subtle">{t('common.none')}</span>
                ) : (
                  draftScope.map((scope) => (
                    <span key={scope} className="tag mono">
                      {scope}
                    </span>
                  ))
                )}
              </div>
            </div>
          ) : null}

          <div className="row row-gap-2 mt-3">
            <Button
              size="sm"
              variant="secondary"
              icon="i-check"
              disabled={!scopeChanged || credential.status === 'revoked'}
              onClick={() => {
                store.tightenScope(credential.id, draftScope);
                toast.push({ message: t('cred.toast.tightened'), tone: 'success' });
              }}
            >
              {t('cred.detail.saveScopes')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!scopeChanged}
              onClick={() => setDraftScope(credential.scope)}
            >
              {t('common.reset')}
            </Button>
            {!scopeChanged ? <span className="subtle fs-xs">{t('cred.detail.scopesUnchanged')}</span> : null}
          </div>
        </section>

        <section className="cred-section">
          <div className="cred-section__head">
            <span className="fs-sm fw-600">{t('cred.detail.employees')}</span>
            <span className="subtle fs-xs">{employees.length}</span>
          </div>
          {employees.length === 0 ? (
            <p className="subtle fs-sm">{t('cred.detail.noEmployees')}</p>
          ) : (
            <div className="wrap row row-gap-3">
              {employees.map((agent) => (
                <span key={agent.id} className="cred-emp">
                  <Avatar name={agent.name} size={18} />
                  {agent.name}
                  <span className="subtle fs-tag">{agentRoleLabel(agent, t)}</span>
                </span>
              ))}
            </div>
          )}
        </section>

        {confirming && credential.status !== 'revoked' ? (
          <Alert tone="danger" title={t('cred.detail.revokeTitle', { name: credential.name })}>
            <p className="mb-2">{t('cred.detail.revokeBody')}</p>
            <ul className="cred-impact">
              <li>
                <Icon name="i-alert" size={12} />
                {t('cred.detail.revokeImpactScope')}
              </li>
              <li>
                <Icon name="i-alert" size={12} />
                {t('cred.detail.revokeImpactFlows', { n: affectedFlows.length })}
              </li>
              <li>
                <Icon name="i-alert" size={12} />
                {t('cred.detail.revokeImpactAgents', { n: employees.length })}
              </li>
            </ul>
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
