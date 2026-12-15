/**
 * Settings §12–16: diagnostics, security & model, experimental, about,
 * organization.
 *
 * These sections are where the product explains its own boundaries: telemetry is
 * off, cloud fallback is opt-in per call, the red lines cannot be delegated away,
 * and the organization surface is honestly labelled Post-V1 instead of being a
 * link to nowhere.
 */
import { useAppState, useStore } from '../../../app/store-context';
import { useI18n, useT } from '../../../core/i18n';
import { redlineRules } from '../../../core/policy/redline';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  KeyValue,
  SectionHeader,
  Select,
  useToast,
} from '../../../design/ui';
import { Icon } from '../../../design/Icon';
import { Block, PostV1Badge, RowSwitch, Section, SettingRow, SimulatedBadge } from './shared';

/* ------------------------------------------------------------- diagnostics */

export function DiagnosticsSection() {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();
  const settings = useAppState((state) => state.settings);
  const packages = useAppState((state) => state.diagnostics);

  const patch = (next: Partial<typeof settings.diagnostics>) => {
    store.setSettings({ diagnostics: { ...settings.diagnostics, ...next } });
  };

  return (
    <Section titleKey="settings.diagnostics.title" descKey="settings.diagnostics.desc">
      <Block>
        <SettingRow label={t('settings.diagnostics.logLevel')} description={t('settings.diagnostics.logLevelHint')} htmlFor="set-log-level">
          <Select
            id="set-log-level"
            value={settings.diagnostics.logLevel}
            onChange={(event) => patch({ logLevel: event.target.value as typeof settings.diagnostics.logLevel })}
          >
            <option value="info">{t('settings.diagnostics.level.info')}</option>
            <option value="debug">{t('settings.diagnostics.level.debug')}</option>
            <option value="warn">{t('settings.diagnostics.level.warn')}</option>
          </Select>
        </SettingRow>

        <SettingRow label={t('settings.diagnostics.telemetry')} description={t('settings.diagnostics.telemetryHint')}>
          <RowSwitch
            checked={settings.diagnostics.telemetry}
            onChange={(next) => patch({ telemetry: next })}
            label={t('settings.diagnostics.telemetry')}
          />
        </SettingRow>

        <SettingRow label={t('settings.diagnostics.inspector')} description={t('settings.diagnostics.inspectorHint')}>
          <RowSwitch
            checked={settings.diagnostics.showStateInspector}
            onChange={(next) => patch({ showStateInspector: next })}
            label={t('settings.diagnostics.inspector')}
          />
        </SettingRow>
      </Block>

      <Card padded>
        <div className="row between mb-3">
          <span className="fs-sm fw-600">{t('settings.diagnostics.packages')}</span>
          <Button
            size="sm"
            variant="primary"
            icon="i-package"
            onClick={() => {
              const created = store.createDiagnosticPackage();
              toast.push({ message: t('settings.diagnostics.created', { path: created.exportPath }), tone: 'success' });
            }}
          >
            {t('settings.diagnostics.create')}
          </Button>
        </div>
        <p className="field__hint mb-3">{t('settings.diagnostics.packageHint')}</p>

        {packages.length === 0 ? (
          <EmptyState
            icon="i-package"
            title={t('settings.diagnostics.emptyTitle')}
            description={t('settings.diagnostics.emptyDesc')}
            action={
              <Button
                size="sm"
                variant="secondary"
                icon="i-package"
                onClick={() => {
                  const created = store.createDiagnosticPackage();
                  toast.push({ message: t('settings.diagnostics.created', { path: created.exportPath }), tone: 'success' });
                }}
              >
                {t('settings.diagnostics.create')}
              </Button>
            }
          />
        ) : (
          <ul className="list">
            {packages.map((entry) => (
              <li key={entry.id} className="diag-row">
                <span className="grow">
                  <span className="fs-sm">{formatDate(entry.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  <span className="field__hint" style={{ display: 'block' }}>
                    {entry.scope.join(' · ')}
                  </span>
                </span>
                <span className="mono subtle fs-tag">{entry.exportPath}</span>
                <Badge tone={entry.masked ? 'success' : 'danger'}>
                  <Icon name={entry.masked ? 'i-lock' : 'i-alert'} size={11} />
                  {entry.masked ? t('settings.diagnostics.masked') : t('settings.diagnostics.unmasked')}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Section>
  );
}

/* ---------------------------------------------------------- security & model */

export function SecurityModelSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);

  return (
    <Section titleKey="settings.security.title" descKey="settings.security.desc">
      <Block>
        <SettingRow label={t('settings.security.cloud')} description={t('settings.security.cloudHint')}>
          <RowSwitch
            checked={settings.cloudFallback.enabled}
            onChange={(next) =>
              store.setSettings({ cloudFallback: { ...settings.cloudFallback, enabled: next } })
            }
            label={t('settings.security.cloud')}
          />
        </SettingRow>

        <SettingRow label={t('settings.security.cap')} description={t('settings.security.capHint')} htmlFor="set-cloud-cap">
          <div className="row row-gap-2">
            <Input
              id="set-cloud-cap"
              type="number"
              min={0}
              max={5000}
              inputSize="sm"
              style={{ width: 96 }}
              disabled={!settings.cloudFallback.enabled}
              value={settings.cloudFallback.monthlyCapUsd}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next) && next >= 0) {
                  store.setSettings({ cloudFallback: { ...settings.cloudFallback, monthlyCapUsd: next } });
                }
              }}
            />
            <span className="fs-sm subtle">{t('settings.security.capUnit')}</span>
          </div>
        </SettingRow>
      </Block>

      <Alert tone="info" title={t('settings.security.optInTitle')}>
        {t('settings.security.optInBody')}
      </Alert>

      <Card padded>
        <div className="row between mb-3">
          <span className="fs-sm fw-600">{t('settings.security.redlines')}</span>
          <Badge tone="danger">
            <Icon name="i-shield" size={11} />
            {t('settings.security.redlinesCount', { n: redlineRules.length })}
          </Badge>
        </div>
        <p className="field__hint mb-3">{t('settings.security.redlinesBody')}</p>
        <ul className="redline-list">
          {redlineRules.map((rule) => (
            <li key={rule.id} className="redline-row">
              <span className="redline-row__icon" aria-hidden>
                <Icon name="i-alert" size={13} />
              </span>
              <span className="grow">{t(rule.labelKey)}</span>
              <Badge tone="danger">{t('settings.security.blocked')}</Badge>
            </li>
          ))}
        </ul>
      </Card>
    </Section>
  );
}

/* ------------------------------------------------------------ experimental */

export function ExperimentalSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);

  return (
    <Section titleKey="settings.experimental.title" descKey="settings.experimental.desc">
      <Alert tone="warn" title={t('settings.experimental.warnTitle')} icon="i-alert">
        {t('settings.experimental.warnBody')}
      </Alert>

      <Block>
        <SettingRow
          label={
            <span className="row row-gap-2">
              {t('settings.experimental.visual')}
              <Badge tone="warn">{t('settings.experimental.independent')}</Badge>
            </span>
          }
          description={t('settings.experimental.visualHint')}
        >
          <RowSwitch
            checked={settings.experimental.visualControl}
            onChange={(next) => store.setSettings({ experimental: { ...settings.experimental, visualControl: next } })}
            label={t('settings.experimental.visual')}
          />
        </SettingRow>
        {settings.experimental.visualControl ? (
          <Alert tone="danger" icon="i-alert" title={t('settings.experimental.independentTitle')}>
            {t('settings.experimental.independentBody')}
          </Alert>
        ) : null}

        <SettingRow
          label={
            <span className="row row-gap-2">
              {t('settings.experimental.events')}
              <PostV1Badge />
            </span>
          }
          description={t('settings.experimental.eventsHint')}
        >
          <RowSwitch
            checked={false}
            disabled
            onChange={() => undefined}
            label={t('settings.experimental.events')}
          />
        </SettingRow>
        <p className="field__hint">{t('settings.experimental.eventsNote')}</p>

        <SettingRow
          label={t('settings.experimental.upcoming')}
          description={t('settings.experimental.upcomingHint')}
        >
          <RowSwitch
            checked={settings.experimental.showUpcoming}
            onChange={(next) => store.setSettings({ experimental: { ...settings.experimental, showUpcoming: next } })}
            label={t('settings.experimental.upcoming')}
          />
        </SettingRow>
      </Block>
    </Section>
  );
}

/* ------------------------------------------------------------------- about */

export function AboutSection() {
  const t = useT();
  return (
    <Section titleKey="settings.about.title" descKey="settings.about.desc">
      <Block>
        <KeyValue
          items={[
            { k: t('settings.about.version'), v: <span className="mono">1.0.0</span> },
            { k: t('settings.about.platform'), v: t('settings.about.platformValue') },
            { k: t('settings.about.build'), v: t('settings.about.buildValue') },
          ]}
        />
      </Block>

      <Alert tone="info" title={t('settings.about.planner')} icon="i-cpu">
        {t('settings.about.plannerBody')}
      </Alert>

      <Card padded>
        <div className="row between mb-3">
          <span className="fs-sm fw-600">{t('settings.about.licences')}</span>
          <span className="subtle fs-xs">{t('settings.about.licencesNote')}</span>
        </div>
        <ul className="list">
          <li className="licence-row">
            <span className="grow">React 19</span>
            <span className="mono subtle fs-xs">MIT</span>
          </li>
          <li className="licence-row">
            <span className="grow">Vite 7</span>
            <span className="mono subtle fs-xs">MIT</span>
          </li>
          <li className="licence-row">
            <span className="grow">TypeScript 5.7</span>
            <span className="mono subtle fs-xs">Apache-2.0</span>
          </li>
          <li className="licence-row">
            <span className="grow">Vitest 3</span>
            <span className="mono subtle fs-xs">MIT</span>
          </li>
        </ul>
      </Card>
    </Section>
  );
}

/* ------------------------------------------------------------ organization */

export function OrganizationSection() {
  const t = useT();
  return (
    <div className="settings-section">
      <SectionHeader
        title={t('settings.org.title')}
        description={t('settings.org.desc')}
        actions={<PostV1Badge />}
      />
      <div className="stack row-gap-4">
        <Alert tone="info" title={t('settings.org.whyTitle')}>
          {t('settings.org.whyBody')}
        </Alert>
        <Card padded>
          <div className="fs-sm fw-600 mb-3">{t('settings.org.planned')}</div>
          <ul className="list">
            <li className="org-row">
              <Icon name="i-users" size={15} />
              <span className="grow">
                <span className="fs-sm">{t('settings.org.itemSso')}</span>
                <span className="field__hint" style={{ display: 'block' }}>
                  {t('settings.org.itemSsoHint')}
                </span>
              </span>
            </li>
            <li className="org-row">
              <Icon name="i-shield" size={15} />
              <span className="grow">
                <span className="fs-sm">{t('settings.org.itemPolicy')}</span>
                <span className="field__hint" style={{ display: 'block' }}>
                  {t('settings.org.itemPolicyHint')}
                </span>
              </span>
            </li>
            <li className="org-row">
              <Icon name="i-key" size={15} />
              <span className="grow">
                <span className="fs-sm">{t('settings.org.itemVault')}</span>
                <span className="field__hint" style={{ display: 'block' }}>
                  {t('settings.org.itemVaultHint')}
                </span>
              </span>
            </li>
            <li className="org-row">
              <Icon name="i-activity" size={15} />
              <span className="grow">
                <span className="fs-sm">{t('settings.org.itemAudit')}</span>
                <span className="field__hint" style={{ display: 'block' }}>
                  {t('settings.org.itemAuditHint')}
                </span>
              </span>
            </li>
          </ul>
        </Card>
        <p className="subtle fs-xs">{t('settings.org.footnote')}</p>
      </div>
      <div className="row row-gap-2 mt-4 mb-2">
        <SimulatedBadge labelKey="settings.org.simulated" />
        <span className="subtle fs-xs">{t('settings.org.simulatedHint')}</span>
      </div>
      <Field label={t('settings.org.workEmail')} hint={t('settings.org.workEmailHint')} htmlFor="set-org-email">
        <Input id="set-org-email" type="email" disabled placeholder={t('settings.org.workEmailPlaceholder')} />
      </Field>
    </div>
  );
}
