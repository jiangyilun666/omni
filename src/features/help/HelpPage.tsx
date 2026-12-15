import { useState } from 'react';
import { useT } from '../../core/i18n';
import { Alert, Badge, Button, Card, KeyValue, Kbd, Modal, SectionHeader, Switch } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { computeAnchor } from '../../core/security/audit';
import { useAppState, useStore } from '../../app/store-context';

export function HelpPage() {
  const store = useStore();
  const t = useT();
  const state = useAppState((snapshot) => snapshot);
  const [resetOpen, setResetOpen] = useState(false);
  const [lastPackage, setLastPackage] = useState<string | null>(null);

  const anchor = computeAnchor(state.audit);
  const model = state.models.find((entry) => entry.loaded);

  return (
    <div className="page page--narrow">
      <SectionHeader title={t('help.title')} description={t('help.desc')} />

      <div className="stack" style={{ gap: 16 }}>
        <Card padded>
          <KeyValue
            items={[
              { k: t('help.version'), v: <span className="mono">1.0.0</span> },
              { k: t('help.build'), v: <span className="mono">omni-1.0.0+preview.2026.12</span> },
              { k: t('help.runtime'), v: <span className="mono">Vite preview · React 19 · deterministic planner</span> },
              { k: t('help.model'), v: model ? `${model.name} (${model.tier})` : t('common.unknown') },
              { k: t('help.hotkey'), v: <Kbd>{state.settings.hotkey}</Kbd> },
              {
                k: t('help.tray'),
                v: state.window.ctx.trayAvailable ? (
                  <Badge tone="success">{t('help.trayOk')}</Badge>
                ) : (
                  <Badge tone="danger">{t('help.trayMissing')}</Badge>
                ),
              },
            ]}
          />
        </Card>

        <Card padded>
          <div className="between mb-2">
            <span className="fw-600">{t('help.audit')}</span>
            <Button size="sm" variant="secondary" icon="i-refresh" onClick={() => store.reloadAuditVerdict()}>
              {t('common.refresh')}
            </Button>
          </div>
          {state.auditVerdict.ok ? (
            <Alert tone="success" title={t('help.auditOk', { n: state.auditVerdict.checked })}>
              <span className="mono fs-tag">anchor {anchor.root.slice(0, 24)}…</span>
            </Alert>
          ) : (
            <Alert tone="danger" title={t('help.auditBroken', { n: state.auditVerdict.brokenAtSeq ?? 0 })}>
              {state.auditVerdict.reason}
            </Alert>
          )}
        </Card>

        <Card padded>
          <div className="between mb-2">
            <div>
              <div className="fw-600">{t('help.diagnostics')}</div>
              <p className="fs-xs text-2 mt-1">{t('help.diagnosticsDesc')}</p>
            </div>
            <Button
              variant="secondary"
              icon="i-download"
              onClick={() => {
                const created = store.createDiagnosticPackage();
                setLastPackage(created.exportPath);
              }}
            >
              {t('help.createDiagnostics')}
            </Button>
          </div>
          {lastPackage ? <Alert tone="success">{t('help.created', { path: lastPackage })}</Alert> : null}
          {state.diagnostics.length > 0 ? (
            <div className="list mt-3">
              {state.diagnostics.slice(0, 4).map((pkg) => (
                <div key={pkg.id} className="row" style={{ gap: 8, fontSize: 'var(--fs-xs)' }}>
                  <Icon name="i-archive" size={13} />
                  <span className="mono truncate grow">{pkg.exportPath}</span>
                  <Badge tone="neutral">{pkg.masked ? 'masked' : 'raw'}</Badge>
                </div>
              ))}
            </div>
          ) : null}
        </Card>

        <Card padded>
          <div className="fw-600 mb-2">{t('help.shortcuts')}</div>
          <p className="fs-xs text-2 mb-3">{t('help.shortcutsDesc')}</p>
          <KeyValue
            items={[
              { k: <Kbd>⌘K</Kbd>, v: t('common.shortcut.search') },
              { k: <Kbd>⌘,</Kbd>, v: t('common.shortcut.settings') },
              { k: <Kbd>Ctrl Alt O</Kbd>, v: t('common.shortcut.summon') },
              { k: <Kbd>Esc</Kbd>, v: t('common.shortcut.escape') },
              { k: <Kbd>↵</Kbd>, v: t('common.shortcut.enter') },
            ]}
          />
        </Card>

        <Card padded>
          <div className="between">
            <div>
              <div className="fw-600">{t('help.inspector')}</div>
              <p className="fs-xs text-2 mt-1">{t('help.inspectorDesc')}</p>
            </div>
            <Switch
              checked={state.settings.diagnostics.showStateInspector}
              onChange={(next) => store.setSettings({ diagnostics: { ...state.settings.diagnostics, showStateInspector: next } })}
              label=""
            />
          </div>
        </Card>

        <Card padded>
          <div className="between">
            <div>
              <div className="fw-600">{t('help.reset')}</div>
              <p className="fs-xs text-2 mt-1">{t('help.resetDesc')}</p>
            </div>
            <Button variant="danger-ghost" icon="i-trash" onClick={() => setResetOpen(true)}>
              {t('help.reset')}
            </Button>
          </div>
        </Card>

        <Card padded>
          <div className="between">
            <div>
              <div className="fw-600">{t('onboarding.welcome')}</div>
              <p className="fs-xs text-2 mt-1">{t('onboarding.welcomeBody')}</p>
            </div>
            <Button variant="secondary" icon="i-sparkle" onClick={() => store.setSettings({ onboarded: false })}>
              {t('onboarding.step', { n: 1, total: 6 })}
            </Button>
          </div>
        </Card>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title={t('help.resetConfirm')}
        description={t('help.resetDesc')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={() => store.resetWorkspace()}>
              {t('common.delete')}
            </Button>
          </>
        }
      />
    </div>
  );
}
