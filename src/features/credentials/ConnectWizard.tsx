/**
 * OAuth 2.0 connect wizard (§6.10) — choose service → authorise → done.
 *
 * Two deliberate honesty choices:
 *  - the "browser opened, waiting for the localhost callback" state is a
 *    simulation and says so, because this build has no network at all;
 *  - the Gitea base URL is validated with `validateConfiguredBase` (URL class 1),
 *    and the dialog spells out why that is allowed to be an intranet address
 *    while a URL an employee constructs may not be.
 */
import { useEffect, useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { validateConfiguredBase } from '../../core/policy/ssrf';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, Spinner, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { SSRF_MESSAGE_KEYS, WIZARD_SERVICES, type ServiceSpec, type WizardService } from './services';
import './credentials.css';

const STEP_LABEL_KEYS = ['cred.wizard.step1', 'cred.wizard.step2', 'cred.wizard.step3'] as const;

type Step = 1 | 2 | 3;
type AuthState = 'idle' | 'waiting' | 'received';

export function ConnectWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  const toast = useToast();

  const [step, setStep] = useState<Step>(1);
  const [serviceId, setServiceId] = useState<WizardService>('github');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const [auth, setAuth] = useState<AuthState>('idle');
  const [token, setToken] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [verifiedLogin, setVerifiedLogin] = useState<string | null>(null);

  const spec = WIZARD_SERVICES.find((entry) => entry.id === serviceId) ?? null;

  /* Reset the whole flow whenever the modal opens, so a cancelled attempt never
     leaks a half-filled form into the next one. */
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setServiceId('github');
    setAuth('idle');
    setBaseUrl('');
    setToken('');
    setTokenError(null);
    setTokenBusy(false);
    setVerifiedLogin(null);
  }, [open]);

  useEffect(() => {
    if (!spec) return;
    setName(spec.defaultName);
    setSelectedScopes(spec.scopes.map((scope) => scope.id));
  }, [spec]);

  // Real-token services: GitHub (PAT) and QQ (OneBot gateway, optional token).
  const isTokenService = spec ? spec.service === 'github' || spec.service === 'qq' || spec.service === 'notion' || spec.service === 'gitea' : false;

  /* Step 2 — only the demo services use the simulated localhost callback; GitHub's
     step 2 is a real personal-access-token form and performs one real verification. */
  useEffect(() => {
    if (step !== 2 || isTokenService) {
      if (step !== 2) setAuth('idle');
      return;
    }
    setAuth('waiting');
    const handle = window.setTimeout(() => setAuth('received'), 1900);
    return () => window.clearTimeout(handle);
  }, [step, isTokenService]);

  const verdict = useMemo(() => (baseUrl.trim() ? validateConfiguredBase(baseUrl) : null), [baseUrl]);

  const baseError = useMemo(() => {
    if (!spec?.needsBaseUrl) return null;
    if (!baseUrl.trim()) return t('cred.wizard.baseRequired');
    if (verdict && !verdict.ok) {
      const code = verdict.code ?? '';
      return t(SSRF_MESSAGE_KEYS[code] ?? 'cred.ssrf.invalidHost');
    }
    return null;
  }, [spec, baseUrl, verdict, t]);

  const canLeaveStep1 = Boolean(spec) && !baseError;

  if (!spec) return null;

  const toggleScope = (scopeId: string) => {
    setSelectedScopes((current) =>
      current.includes(scopeId) ? current.filter((id) => id !== scopeId) : [...current, scopeId],
    );
  };

  const verifyAndConnect = async () => {
    if (!spec || !isTokenService) return;
    const scopes = spec.scopes.filter((scope) => selectedScopes.includes(scope.id)).map((scope) => scope.id);
    if (scopes.length === 0) return;
    if ((spec.service === 'github' || spec.service === 'notion' || spec.service === 'gitea') && !token.trim()) {
      setTokenError(t('cred.token.required'));
      return;
    }
    if (spec.needsBaseUrl && (!verdict?.ok || !verdict.href)) {
      setTokenError(baseError ?? t('cred.wizard.baseRequired'));
      return;
    }
    setTokenBusy(true);
    setTokenError(null);
    try {
      const result = await store.connectWithToken({
        service: spec.service as 'github' | 'qq' | 'notion' | 'gitea',
        name: name.trim() || spec.defaultName,
        scope: scopes,
        token,
        ...(spec.needsBaseUrl && verdict?.href ? { baseUrl: verdict.href } : {}),
      });
      if (!result.ok) {
        const map: Record<string, string> = {
          CONN_TOKEN_EXPIRED:
            spec.service === 'qq'
              ? 'cred.token.qqAuth'
              : spec.service === 'notion'
                ? 'cred.token.notionAuth'
                : spec.service === 'gitea'
                  ? 'cred.token.giteaAuth'
                  : 'cred.token.invalid',
          CONN_FORBIDDEN:
            spec.service === 'qq'
              ? 'cred.token.qqAuth'
              : spec.service === 'notion'
                ? 'cred.token.notionAuth'
                : spec.service === 'gitea'
                  ? 'cred.token.giteaAuth'
                  : 'cred.token.forbidden',
          CONN_BAD_RESPONSE: spec.service === 'qq' ? 'cred.token.qqGateway' : 'cred.token.failed',
          NET_OFFLINE: 'cred.token.network',
          NET_TIMEOUT: 'cred.token.network',
          NET_ERROR: 'cred.token.network',
          SSRF_BLOCKED: 'cred.token.blocked',
        };
        setTokenError(t(map[result.errorCode ?? ''] ?? 'cred.token.failed'));
        return;
      }
      setVerifiedLogin(result.account ?? null);
      setAuth('received');
      setToken('');
      setStep(3);
      toast.push({ message: t('cred.token.connected', { account: result.account ?? t(spec.nameKey) }), tone: 'success' });
    } finally {
      setTokenBusy(false);
    }
  };

  const finish = () => {
    const scopes = spec.scopes.filter((scope) => selectedScopes.includes(scope.id)).map((scope) => scope.id);
    if (scopes.length === 0) return;
    // GitHub is connected (and the token sealed) when verification succeeds, so the
    // last step only reports it — creating the credential again would duplicate it.
    if (isTokenService) {
      onClose();
      return;
    }
    // The store records `settings.configuredBases[0]` as a self-hosted base, so
    // the validated URL has to be promoted before the credential is created.
    if (spec.needsBaseUrl && verdict?.ok && verdict.href) {
      const next = [verdict.href, ...settings.configuredBases.filter((base) => base !== verdict.href)].slice(0, 8);
      store.setSettings({ configuredBases: next });
    }
    store.connectService(spec.service, name.trim() || spec.defaultName, scopes);
    toast.push({ message: t('cred.toast.connected', { service: t(spec.nameKey) }), tone: 'success' });
    onClose();
  };

  const summary = (
    <ol className="wizard-steps">
      {STEP_LABEL_KEYS.map((key, index) => {
        const index1 = (index + 1) as Step;
        const state = index1 === step ? 'current' : index1 < step ? 'done' : 'todo';
        return (
          <li key={key} className={`wizard-step wizard-step--${state}`}>
            <span className="wizard-step__dot" aria-hidden>
              {index1 < step ? <Icon name="i-check" size={11} /> : index + 1}
            </span>
            <span className="wizard-step__label">{t(key)}</span>
          </li>
        );
      })}
    </ol>
  );

  const footer =
    step === 1 ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('cred.wizard.cancel')}
        </Button>
        <Button variant="primary" iconRight="i-arrow-right" disabled={!canLeaveStep1} onClick={() => setStep(2)}>
          {t('cred.wizard.next')}
        </Button>
      </>
    ) : step === 2 ? (
      <>
        <Button variant="ghost" onClick={() => setStep(1)} disabled={tokenBusy}>
          {t('cred.wizard.back')}
        </Button>
        {isTokenService ? (
          <Button
            variant="primary"
            icon="i-key"
            loading={tokenBusy}
            disabled={tokenBusy || (spec.service === 'github' && token.trim().length === 0) || selectedScopes.length === 0}
            onClick={() => void verifyAndConnect()}
          >
            {tokenBusy ? t('cred.token.verifying') : t('cred.token.verify')}
          </Button>
        ) : (
          <Button
            variant="primary"
            iconRight="i-arrow-right"
            disabled={auth !== 'received' || selectedScopes.length === 0}
            onClick={() => setStep(3)}
          >
            {t('cred.wizard.next')}
          </Button>
        )}
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('cred.wizard.cancel')}
        </Button>
        <Button variant="primary" icon="i-check" onClick={finish}>
          {t('cred.wizard.finish')}
        </Button>
      </>
    );

  return (
    <Modal open={open} onClose={onClose} title={t('cred.wizard.title')} description={t('cred.wizard.desc')} size="lg" footer={footer}>
      {summary}

      {step === 1 ? (
        <div className="stack row-gap-4">
          <div className="wizard-services" role="group" aria-label={t('cred.wizard.step1')}>
            {WIZARD_SERVICES.map((entry) => (
              <ServiceOption
                key={entry.id}
                spec={entry}
                selected={entry.id === serviceId}
                onSelect={() => setServiceId(entry.id)}
              />
            ))}
          </div>

          <Field label={t('cred.wizard.nameLabel')} hint={t('cred.wizard.nameHint')} htmlFor="cred-wizard-name">
            <Input id="cred-wizard-name" value={name} onChange={(event) => setName(event.target.value)} />
          </Field>

          {spec.needsBaseUrl ? (
            <>
              <Field
                label={t('cred.wizard.baseUrl')}
                hint={t('cred.wizard.baseUrlHint')}
                error={baseError}
                htmlFor="cred-wizard-base"
              >
                <Input
                  id="cred-wizard-base"
                  value={baseUrl}
                  placeholder={t('cred.wizard.baseUrlPlaceholder')}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  inputMode="url"
                />
              </Field>
              <Alert tone="info" title={t('cred.wizard.urlClassTitle')}>
                <p className="mb-1">{t('cred.wizard.urlClassConfigured')}</p>
                <p>{t('cred.wizard.urlClassDynamic')}</p>
              </Alert>
            </>
          ) : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="stack row-gap-4">
          <div className="wizard-scopes">
            <div className="row between mb-2">
              <span className="fs-sm fw-600">{t('cred.wizard.authScopes')}</span>
              <Badge tone="neutral">
                <Icon name="i-lock" size={11} />
                {seedLabel(spec.credentialType, t)}
              </Badge>
            </div>
            <ul className="list">
              {spec.scopes.map((scope) => (
                <li key={scope.id} className="wizard-scope">
                  <Checkbox
                    checked={selectedScopes.includes(scope.id)}
                    onChange={() => toggleScope(scope.id)}
                    label={
                      <span>
                        <span className="mono">{scope.id}</span>
                        <span className="field__hint" style={{ display: 'block' }}>
                          {t(scope.labelKey)}
                        </span>
                      </span>
                    }
                  />
                </li>
              ))}
            </ul>
            {selectedScopes.length === 0 ? (
              <span className="field__error">
                <Icon name="i-alert" size={12} />
                {t('cred.wizard.emptyScopes')}
              </span>
            ) : null}
          </div>

          {isTokenService ? (
            <>
              <Field
                label={t(spec.service === 'qq' ? 'cred.token.qqLabel' : spec.service === 'notion' ? 'cred.token.notionLabel' : spec.service === 'gitea' ? 'cred.token.giteaLabel' : 'cred.token.label')}
                hint={t(spec.service === 'qq' ? 'cred.token.qqHint' : spec.service === 'notion' ? 'cred.token.notionHint' : spec.service === 'gitea' ? 'cred.token.giteaHint' : 'cred.token.hint')}
                htmlFor="cred-wizard-token"
                error={tokenError ?? undefined}
              >
                <Input
                  id="cred-wizard-token"
                  type="password"
                  value={token}
                  placeholder={t(spec.service === 'qq' ? 'cred.token.qqPlaceholder' : spec.service === 'notion' ? 'cred.token.notionPlaceholder' : spec.service === 'gitea' ? 'cred.token.giteaPlaceholder' : 'cred.token.placeholder')}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    setToken(event.target.value);
                    setTokenError(null);
                  }}
                />
              </Field>
              <Alert tone="info" title={t(spec.service === 'qq' ? 'cred.token.qqHintTitle' : 'cred.token.hintTitle')}>
                {t(spec.service === 'qq' ? 'cred.token.qqHint' : spec.service === 'notion' ? 'cred.token.notionHint' : spec.service === 'gitea' ? 'cred.token.giteaHint' : 'cred.token.hint')}
              </Alert>
            </>
          ) : (
            <>
              <div className="wizard-wait" role="status" aria-live="polite">
                {auth === 'received' ? (
                  <Icon name="i-check" size={16} />
                ) : (
                  <Spinner size={15} />
                )}
                <div className="grow">
                  <div className="fs-sm fw-500">
                    {auth === 'received'
                      ? t('cred.wizard.authReceived')
                      : t('cred.wizard.authTitle', { service: t(spec.nameKey) })}
                  </div>
                  <div className="field__hint">{auth === 'received' ? t('cred.wizard.doneSealed') : t('cred.wizard.authWaiting')}</div>
                </div>
                {auth === 'waiting' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="i-x"
                    onClick={() => {
                      setStep(1);
                    }}
                  >
                    {t('cred.wizard.cancel')}
                  </Button>
                ) : null}
              </div>

              <p className="subtle fs-xs">{t('cred.wizard.authWaitingHint')}</p>
              <Alert tone="warn">{t('cred.wizard.demoNotice')}</Alert>
            </>
          )}
        </div>
      ) : null}

      {step === 3 ? (
        <div className="stack row-gap-4">
          <div className="row row-gap-3">
            <span className="wizard-done__mark" aria-hidden>
              <Icon name="i-check" size={18} />
            </span>
            <div>
              <div className="fw-600">{t('cred.wizard.doneTitle', { service: t(spec.nameKey) })}</div>
              <div className="subtle fs-sm">{t('cred.wizard.doneBody')}</div>
              {verifiedLogin ? (
                <div className="row row-gap-2" style={{ marginTop: 4 }}>
                  <Badge tone="success">@{verifiedLogin}</Badge>
                </div>
              ) : null}
            </div>
          </div>
          <ul className="cred-done-list">
            <li>{t('cred.wizard.doneSealed')}</li>
            <li>{t('cred.wizard.doneAudit')}</li>
            <li>{t('cred.wizard.doneFlows')}</li>
          </ul>
          <div className="wizard-summary">
            <span className="subtle fs-xs">{t('cred.col.scope')}</span>
            <div className="wrap row row-gap-2">
              {spec.scopes
                .filter((scope) => selectedScopes.includes(scope.id))
                .map((scope) => (
                  <span key={scope.id} className="tag mono">
                    {scope.id}
                  </span>
                ))}
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

function ServiceOption({
  spec,
  selected,
  onSelect,
}: {
  spec: ServiceSpec;
  selected: boolean;
  onSelect: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`wizard-service${selected ? ' wizard-service--selected' : ''}`}
      onClick={onSelect}
    >
      <span className="wizard-service__icon" aria-hidden>
        <Icon name={spec.icon} size={17} />
      </span>
      <span className="grow">
        <span className="wizard-service__name">{t(spec.nameKey)}</span>
        <span className="field__hint" style={{ display: 'block' }}>
          {t(spec.hintKey)}
        </span>
      </span>
      {selected ? <Icon name="i-check" size={15} /> : null}
    </button>
  );
}
