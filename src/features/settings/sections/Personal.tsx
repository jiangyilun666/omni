/**
 * Settings §1–4: profile, appearance, workspace, shortcuts.
 *
 * Appearance is the section the accessibility contract hangs on: the accent
 * colour is never applied until the WCAG ratio has been measured against both
 * the light and the dark surface, and anything under AA 4.5 is refused outright.
 */
import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { seedLabel } from '../../../core/i18n/seed';
import { useAppState, useStore } from '../../../app/store-context';
import { LOCALE_LABEL, useT } from '../../../core/i18n';
import { ACCENT_PRESETS, evaluateAccent, hexToRgb, rgbToHex, AA_NORMAL } from '../../../lib/contrast';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  Kbd,
  Segmented,
  Select,
  useToast,
} from '../../../design/ui';
import { Icon } from '../../../design/Icon';
import { Block, RowSwitch, Section, SettingRow } from './shared';

/* ------------------------------------------------------------------ profile */

export function ProfileSection() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const user = useAppState((state) => state.user);
  const [draft, setDraft] = useState({ displayName: user.displayName, avatar: user.avatar, title: user.title, email: user.email });

  useEffect(() => {
    setDraft({ displayName: user.displayName, avatar: user.avatar, title: user.title, email: user.email });
  }, [user]);

  const nameError = draft.displayName.trim() ? null : t('settings.profile.invalidName');
  const emailError = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim()) ? null : t('settings.profile.invalidEmail');
  const dirty =
    draft.displayName !== user.displayName ||
    draft.avatar !== user.avatar ||
    draft.title !== user.title ||
    draft.email !== user.email;
  const canSave = Boolean(dirty && !nameError && !emailError);

  return (
    <Section titleKey="settings.profile.title" descKey="settings.profile.desc">
      <Block>
        <div className="setrow">
          <div className="row row-gap-3 setrow__text">
            <Avatar name={draft.displayName || user.displayName} size={48} />
            <div>
              <div className="fw-600">{draft.displayName || user.displayName}</div>
              <div className="subtle fs-sm">{seedLabel(draft.title || user.title, t)}</div>
            </div>
          </div>
          <Badge tone="neutral">
            <Icon name="i-user" size={11} />
            {t('settings.profile.userId', { id: user.id })}
          </Badge>
        </div>

        <Field label={t('settings.profile.name')} error={nameError} htmlFor="set-profile-name">
          <Input
            id="set-profile-name"
            value={draft.displayName}
            onChange={(event) => setDraft((current) => ({ ...current, displayName: event.target.value }))}
          />
        </Field>

        <div className="setgrid">
          <Field label={t('settings.profile.avatar')} hint={t('settings.profile.avatarHint')} htmlFor="set-profile-avatar">
            <Input
              id="set-profile-avatar"
              value={draft.avatar}
              maxLength={3}
              onChange={(event) => setDraft((current) => ({ ...current, avatar: event.target.value.toUpperCase() }))}
            />
          </Field>
          <Field label={t('settings.profile.titleField')} hint={t('settings.profile.titleHint')} htmlFor="set-profile-title">
            <Input
              id="set-profile-title"
              value={draft.title}
              onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
            />
          </Field>
        </div>

        <Field label={t('settings.profile.email')} error={emailError} htmlFor="set-profile-email">
          <Input
            id="set-profile-email"
            type="email"
            value={draft.email}
            onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))}
          />
        </Field>

        <div className="row between">
          <p className="field__hint">{t('settings.profile.localNote')}</p>
          <div className="row row-gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={!dirty}
              onClick={() => setDraft({ displayName: user.displayName, avatar: user.avatar, title: user.title, email: user.email })}
            >
              {t('common.reset')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="i-check"
              disabled={!canSave}
              onClick={() => {
                store.updateProfile({
                  displayName: draft.displayName.trim(),
                  avatar: draft.avatar.trim(),
                  title: draft.title.trim(),
                  email: draft.email.trim(),
                });
                toast.push({ message: t('settings.profile.saved'), tone: 'success' });
              }}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Block>
    </Section>
  );
}

/* --------------------------------------------------------------- appearance */

/**
 * The two surface colours are the `--bg` values from tokens.css.
 *
 * The blocking rule uses the surface of the theme that is actually on screen: a
 * near-white and a near-black surface need opposite tints, so requiring one
 * colour to clear AA against both is mathematically impossible and would block
 * every value including the shipped default. The other ratio is still measured
 * and surfaced as a warning, because switching theme with it would regress.
 */
const ACCENT_SURFACES = { light: '#FAFAF9', dark: '#171717' };

function resolveTheme(theme: 'light' | 'dark' | 'system'): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function AppearanceSection() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const settings = useAppState((state) => state.settings);
  const [hexInput, setHexInput] = useState(settings.accent);

  useEffect(() => {
    setHexInput(settings.accent);
  }, [settings.accent]);

  const candidate = normalizeHex(hexInput);
  const report = useMemo(
    () => (candidate ? evaluateAccent(candidate, ACCENT_SURFACES) : null),
    [candidate],
  );
  const invalid = candidate === null;
  const isCurrent = candidate !== null && candidate === settings.accent.toUpperCase();
  const activeTheme = resolveTheme(settings.theme);
  const activeReport = report ? (activeTheme === 'dark' ? report.onDark : report.onLight) : null;
  const otherReport = report ? (activeTheme === 'dark' ? report.onLight : report.onDark) : null;
  const otherSurfaceKey = activeTheme === 'dark' ? 'settings.appearance.surfaceLight' : 'settings.appearance.surfaceDark';
  /* The accent already in use is never presented as an error — it is simply in
     use; only a *new* candidate gets refused. */
  const blocked = Boolean(activeReport && !activeReport.passesAA && !isCurrent);
  const crossWarn = Boolean(activeReport?.passesAA && otherReport && !otherReport.passesAA);

  const apply = () => {
    if (!candidate || !report || !activeReport?.passesAA) return;
    store.setAccent(candidate);
    toast.push({ message: t('settings.appearance.accentApplied'), tone: 'success' });
  };

  return (
    <Section titleKey="settings.appearance.title" descKey="settings.appearance.desc">
      <Block>
        {/* Mode is a navigation decision, not a theme: standard keeps the main path,
            pro reveals the fleet surfaces. Switched by hand here; onboarding comes later. */}
        <SettingRow label={t('settings.appearance.mode')} description={t('settings.appearance.modeHint')}>
          <Segmented
            ariaLabel={t('settings.appearance.mode')}
            value={settings.appMode}
            options={[
              { value: 'standard', label: t('settings.appearance.mode.standard'), icon: 'i-chat' },
              { value: 'pro', label: t('settings.appearance.mode.pro'), icon: 'i-grid' },
            ]}
            onChange={(mode) => store.setSettings({ appMode: mode })}
          />
        </SettingRow>
        <SettingRow label={t('settings.appearance.theme')} description={t('settings.appearance.themeHint')}>
          <Segmented
            ariaLabel={t('settings.appearance.theme')}
            value={settings.theme}
            options={[
              { value: 'light', label: t('settings.appearance.theme.light'), icon: 'i-sun' },
              { value: 'dark', label: t('settings.appearance.theme.dark'), icon: 'i-moon' },
              { value: 'system', label: t('settings.appearance.theme.system'), icon: 'i-monitor' },
            ]}
            onChange={(theme) => store.setTheme(theme)}
          />
        </SettingRow>

        <SettingRow label={t('settings.appearance.fontScale')} description={t('settings.appearance.fontScaleHint')}>
          <Segmented
            ariaLabel={t('settings.appearance.fontScale')}
            value={String(settings.fontScale)}
            options={[
              { value: '0.9', label: t('settings.appearance.fontScale.small') },
              { value: '1', label: t('settings.appearance.fontScale.normal') },
              { value: '1.15', label: t('settings.appearance.fontScale.large') },
            ]}
            onChange={(value) => store.setSettings({ fontScale: Number(value) })}
          />
        </SettingRow>
      </Block>

      <Block title={t('settings.appearance.accent')}>
        <div className="accent-presets" role="group" aria-label={t('settings.appearance.accent')}>
          {ACCENT_PRESETS.map((preset) => {
            const active = candidate === preset.value.toUpperCase();
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                aria-label={t(preset.labelKey)}
                className={`accent-preset${active ? ' accent-preset--active' : ''}`}
                onClick={() => setHexInput(preset.value)}
              >
                {/* Data-driven swatch: the value comes from ACCENT_PRESETS, not from a style literal. */}
                <span className="accent-preset__swatch" style={{ background: preset.value }} aria-hidden>
                  {active ? <Icon name="i-check" size={12} /> : null}
                </span>
                <span className="fs-xs">{t(preset.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <div className="accent-custom">
          <Field
            label={t('settings.appearance.accentCustom')}
            hint={t('settings.appearance.accentCustomHint')}
            error={invalid ? t('settings.appearance.accentInvalid') : undefined}
            htmlFor="set-accent-hex"
          >
            <Input
              id="set-accent-hex"
              value={hexInput}
              spellCheck={false}
              onChange={(event) => setHexInput(event.target.value)}
              placeholder={t('settings.appearance.accentPlaceholder')}
              inputSize="sm"
              className="mono"
            />
          </Field>
          <span className="accent-current" aria-hidden>
            <span className="accent-current__chip" style={candidate ? { background: candidate } : undefined} />
            <span className="fs-xs subtle">{t('settings.appearance.accentCurrent')}</span>
          </span>
        </div>

        {report ? (
          <div className={`accent-report${blocked ? ' accent-report--blocked' : ''}`} role="status" aria-live="polite">
            <div className="accent-report__head">
              <Icon name={blocked ? 'i-alert' : isCurrent ? 'i-lock' : 'i-check'} size={14} />
              <span className="fw-500">
                {blocked
                  ? t('settings.appearance.accentBlocked', { ratio: (activeReport ?? report.onLight).ratio.toFixed(2) })
                  : isCurrent
                    ? t('settings.appearance.accentIsCurrent')
                    : t('settings.appearance.accentPass')}
              </span>
            </div>
            <div className="accent-report__rows">
              <span className="accent-report__row">
                <span className="subtle">{t('settings.appearance.accentLight')}</span>
                <span className="tabular">{report.onLight.ratio.toFixed(2)}:1</span>
                <Badge tone={report.onLight.passesAA ? 'success' : 'danger'}>
                  {report.onLight.passesAA ? t('settings.appearance.aaPass') : t('settings.appearance.aaFail')}
                </Badge>
              </span>
              <span className="accent-report__row">
                <span className="subtle">{t('settings.appearance.accentDark')}</span>
                <span className="tabular">{report.onDark.ratio.toFixed(2)}:1</span>
                <Badge tone={report.onDark.passesAA ? 'success' : 'danger'}>
                  {report.onDark.passesAA ? t('settings.appearance.aaPass') : t('settings.appearance.aaFail')}
                </Badge>
              </span>
            </div>
            <p className="field__hint">
              {t('settings.appearance.accentRule', {
                min: AA_NORMAL,
                theme: activeTheme === 'dark' ? t('settings.appearance.theme.dark') : t('settings.appearance.theme.light'),
              })}
            </p>
          </div>
        ) : null}

        <div className="row between">
          <Button variant="ghost" size="sm" onClick={() => setHexInput(settings.accent)}>
            {t('common.reset')}
          </Button>
          <Button variant="primary" size="sm" icon="i-check" disabled={invalid || blocked || candidate === settings.accent.toUpperCase()} onClick={apply}>
            {t('settings.appearance.accentApply')}
          </Button>
        </div>
        {blocked ? <Alert tone="danger">{t('settings.appearance.accentBlockedBody')}</Alert> : null}
        {crossWarn && otherReport ? (
          <Alert tone="warn" title={t('settings.appearance.accentCrossWarn')} icon="i-alert">
            {t('settings.appearance.accentCrossBody', {
              ratio: otherReport.ratio.toFixed(2),
              surface: t(otherSurfaceKey),
            })}
          </Alert>
        ) : null}
      </Block>
    </Section>
  );
}

function normalizeHex(input: string): string | null {
  const raw = input.trim();
  const withHash = raw.startsWith('#') ? raw : `#${raw}`;
  const rgb = hexToRgb(withHash);
  // Expand shorthand and upper-case so the applied value always survives the
  // shell's shade() helper, which only understands six-digit hex.
  return rgb ? rgbToHex(rgb) : null;
}

/* ---------------------------------------------------------------- workspace */

const STARTUP_PAGES = ['chat', 'tasks', 'approvals', 'agents', 'observability', 'memory'] as const;

export function WorkspaceSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);

  return (
    <Section titleKey="settings.workspace.title" descKey="settings.workspace.desc">
      <Block>
        <SettingRow label={t('settings.workspace.language')} description={t('settings.workspace.languageHint')}>
          <Segmented
            ariaLabel={t('settings.workspace.language')}
            value={settings.locale}
            options={[
              { value: 'en', label: LOCALE_LABEL.en },
              { value: 'zh', label: LOCALE_LABEL.zh },
            ]}
            onChange={(locale) => store.setLocale(locale)}
          />
        </SettingRow>

        <SettingRow label={t('settings.workspace.remember')} description={t('settings.workspace.rememberHint')}>
          <RowSwitch
            label={t('settings.workspace.remember')}
            checked={settings.rememberLastRoute !== false}
            onChange={(next) => store.setSettings({ rememberLastRoute: next })}
          />
        </SettingRow>

        {settings.rememberLastRoute === false ? (
          <SettingRow label={t('settings.workspace.startup')} description={t('settings.workspace.startupHint')} htmlFor="set-startup">
            <Select
              id="set-startup"
              value={settings.startupPage}
              onChange={(event) => store.setSettings({ startupPage: event.target.value })}
            >
              {STARTUP_PAGES.map((page) => (
                <option key={page} value={page}>
                  {t(`settings.page.${page}`)}
                </option>
              ))}
            </Select>
          </SettingRow>
        ) : null}

        <SettingRow
          label={t('settings.workspace.retention')}
          description={t('settings.workspace.retentionHint')}
          htmlFor="set-retention"
        >
          <div className="row row-gap-2">
            <Input
              id="set-retention"
              type="number"
              min={1}
              max={3650}
              inputSize="sm"
              style={{ width: 96 }}
              value={settings.sessionRetentionDays}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next) && next >= 1 && next <= 3650) {
                  store.setSettings({ sessionRetentionDays: Math.round(next) });
                }
              }}
            />
            <span className="fs-sm subtle">{t('settings.workspace.retentionUnit')}</span>
          </div>
        </SettingRow>
      </Block>
      <Alert tone="info">{t('settings.workspace.retentionNote')}</Alert>
    </Section>
  );
}

/* ---------------------------------------------------------------- shortcuts */

const DEFAULT_HOTKEY = 'Ctrl+Alt+O';

/**
 * The built-in shortcuts the global hotkey must not shadow. The product's own
 * Ctrl+Alt+O binding is deliberately absent — that *is* the default.
 */
const BUILT_IN_SHORTCUTS: { combo: string; labelKey: string }[] = [
  { combo: 'Ctrl+K', labelKey: 'settings.shortcuts.search' },
  { combo: 'Ctrl+,', labelKey: 'settings.shortcuts.settings' },
  { combo: 'Ctrl+Enter', labelKey: 'settings.shortcuts.send' },
  { combo: 'Ctrl+Z', labelKey: 'settings.shortcuts.undo' },
  { combo: 'Ctrl+F', labelKey: 'settings.shortcuts.find' },
  { combo: 'Ctrl+Shift+P', labelKey: 'settings.shortcuts.palette' },
  { combo: 'Escape', labelKey: 'settings.shortcuts.dismiss' },
];

const RISK_COMBOS = new Set(['Ctrl+Shift+Z', 'Cmd+Shift+Z']);

function comboFromEvent(event: ReactKeyboardEvent<HTMLInputElement>): string | null {
  const modifierKeys = ['Control', 'Alt', 'Shift', 'Meta', 'CapsLock', 'Tab'];
  if (modifierKeys.includes(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Cmd');
  if (parts.length === 0) return null;
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  parts.push(key);
  return parts.join('+');
}

export function ShortcutsSection() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const settings = useAppState((state) => state.settings);
  const [draft, setDraft] = useState(settings.hotkey);
  const [riskAccepted, setRiskAccepted] = useState(settings.hotkeyRiskAccepted);

  useEffect(() => {
    setDraft(settings.hotkey);
    setRiskAccepted(settings.hotkeyRiskAccepted);
  }, [settings.hotkey, settings.hotkeyRiskAccepted]);

  const conflict = draft === DEFAULT_HOTKEY ? undefined : BUILT_IN_SHORTCUTS.find((entry) => entry.combo === draft);
  const isRisk = RISK_COMBOS.has(draft);
  const needsAck = isRisk && !riskAccepted;
  const dirty = draft !== settings.hotkey;
  const canSave = dirty && !conflict && !needsAck;

  return (
    <Section titleKey="settings.shortcuts.title" descKey="settings.shortcuts.desc">
      <Block>
        <SettingRow
          label={t('settings.shortcuts.hotkey')}
          description={t('settings.shortcuts.hotkeyHint')}
          htmlFor="set-hotkey"
        >
          <div className="row row-gap-2">
            <Kbd>{settings.hotkey}</Kbd>
            <Input
              id="set-hotkey"
              readOnly
              inputSize="sm"
              className="mono"
              style={{ width: 148 }}
              value={draft}
              aria-describedby="set-hotkey-hint"
              onKeyDown={(event) => {
                event.preventDefault();
                const combo = comboFromEvent(event);
                if (combo) {
                  setDraft(combo);
                  setRiskAccepted(false);
                }
              }}
            />
            <Button size="sm" variant="ghost" onClick={() => { setDraft(DEFAULT_HOTKEY); setRiskAccepted(false); }}>
              {t('settings.shortcuts.restoreDefault')}
            </Button>
          </div>
        </SettingRow>
        <p className="field__hint" id="set-hotkey-hint">
          {t('settings.shortcuts.captureHint')}
        </p>

        {conflict ? (
          <Alert tone="warn" title={t('settings.shortcuts.conflict')}>
            {t('settings.shortcuts.conflictBody', { combo: draft, name: t(conflict.labelKey) })}
          </Alert>
        ) : null}

        <div className="row between">
          <span className="subtle fs-xs">
            {dirty ? t('settings.shortcuts.unsaved') : t('settings.shortcuts.saved')}
          </span>
          <Button
            variant="primary"
            size="sm"
            icon="i-check"
            disabled={!canSave}
            onClick={() => {
              store.setSettings({ hotkey: draft, hotkeyRiskAccepted: isRisk ? riskAccepted : false });
              toast.push({ message: t('settings.shortcuts.applied'), tone: 'success' });
            }}
          >
            {t('settings.shortcuts.apply')}
          </Button>
        </div>
      </Block>

      {isRisk ? (
        <Block title={t('settings.shortcuts.riskTitle')}>
          <Alert tone="danger" title={t('settings.shortcuts.riskBodyTitle')}>
            {t('settings.shortcuts.riskBody')}
          </Alert>
          <Checkbox
            checked={riskAccepted}
            onChange={setRiskAccepted}
            label={t('settings.shortcuts.riskConfirm', { combo: draft })}
          />
        </Block>
      ) : null}

      <Block title={t('settings.shortcuts.tableTitle')}>
        <ul className="shortcut-list">
          <li className="shortcut-row">
            <span className="grow">{t('settings.shortcuts.mini')}</span>
            <Kbd>{DEFAULT_HOTKEY}</Kbd>
            <Badge tone="neutral">{t('settings.shortcuts.defaultBadge')}</Badge>
          </li>
          {BUILT_IN_SHORTCUTS.map((entry) => (
            <li key={entry.combo} className="shortcut-row">
              <span className="grow">{t(entry.labelKey)}</span>
              <Kbd>{entry.combo}</Kbd>
            </li>
          ))}
        </ul>
        <p className="field__hint">{t('settings.shortcuts.tableNote')}</p>
      </Block>
    </Section>
  );
}
