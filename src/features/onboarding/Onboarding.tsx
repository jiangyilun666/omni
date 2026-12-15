/**
 * First run: language → brand → capability → mode. Three beats, not six.
 *
 * Two invariants this file is built around:
 *
 * 1. **It can never trap the user.** `settings.onboarded` is written the moment the flow
 *    mounts, so killing the process on step 2 still means the next launch goes straight to
 *    the app. Closing the overlay is a *session* flag (`ui.onboardingOpen`), which is why
 *    writing the flag does not unmount the flow under our feet.
 * 2. **Keyboard is a first-class path.** Focus lands on the primary action, Tab moves
 *    between cards, Enter activates, Esc skips — the same contract regardless of step.
 *
 * Pacing is deliberately slower than the app (400–600ms with a stagger): this is the brand
 * moment, not a tool transition.
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../core/i18n';
import { Button } from '../../design/ui';
import { Icon, type IconId } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';
import { LocaleStep } from './LocaleStep';

const CAPABILITIES: { icon: IconId; titleKey: string; hintKey: string }[] = [
  { icon: 'i-inbox', titleKey: 'onboarding.cap.organise', hintKey: 'onboarding.cap.organiseHint' },
  { icon: 'i-gitpr', titleKey: 'onboarding.cap.review', hintKey: 'onboarding.cap.reviewHint' },
  { icon: 'i-db', titleKey: 'onboarding.cap.summarise', hintKey: 'onboarding.cap.summariseHint' },
];

export function Onboarding() {
  const store = useStore();
  const t = useT();
  const settings = useAppState((state) => state.settings);
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<'standard' | 'pro'>('standard');
  const [localeChosen, setLocaleChosen] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);

  const finish = (chosen: 'standard' | 'pro') => {
    // The only write of `appMode` in the whole codebase outside Settings, and it is the
    // last thing the flow does — so a failure here leaves a working standard workspace.
    store.setSettings({ appMode: chosen });
    store.dismissOnboarding();
  };

  useEffect(() => {
    // Written on mount, not on finish: whatever happens next — Esc, a crash, a hard kill —
    // the next launch goes straight into the app instead of replaying the intro.
    store.setSettings({ onboarded: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Focus the step's primary action so Enter works without touching the mouse.
    innerRef.current?.querySelector<HTMLButtonElement>('.btn--primary')?.focus();
    // Also re-runs when the language step hands over — otherwise focus stays on <body>
    // for the first beat, and Enter does nothing.
  }, [step, localeChosen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        store.dismissOnboarding();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);

  if (!localeChosen) return <LocaleStep onDone={() => setLocaleChosen(true)} />;

  return (
    <div className="onb" role="dialog" aria-modal="true" aria-labelledby="onb-title">
      <button type="button" className="onb__skip" onClick={() => store.dismissOnboarding()}>
        {t('onboarding.skip')}
        <kbd>Esc</kbd>
      </button>

      <div className="onb__inner" key={step} ref={innerRef}>
        {step === 0 ? (
          <section className="onb__beat">
            <h1 className="onb__title" id="onb-title">
              {t('onboarding.brandTitle')}
            </h1>
            <p className="onb__sub">{t('onboarding.brandSub')}</p>
            <p className="onb__trust">
              <Icon name="i-lock" size={12} />
              {t('onboarding.trust')}
            </p>
            <Button variant="primary" size="md" onClick={() => setStep(1)}>
              {t('onboarding.start')}
            </Button>
          </section>
        ) : null}

        {step === 1 ? (
          <section className="onb__beat">
            <h1 className="onb__title" id="onb-title">
              {t('onboarding.capTitle')}
            </h1>
            <div className="onb__cards">
              {CAPABILITIES.map((capability, index) => (
                <div className="onb__card" key={capability.titleKey} style={{ animationDelay: `${120 + index * 80}ms` }}>
                  <span className="onb__cardicon">
                    <Icon name={capability.icon} size={15} />
                  </span>
                  <span className="onb__cardtitle">{t(capability.titleKey)}</span>
                  <span className="onb__cardhint">{t(capability.hintKey)}</span>
                </div>
              ))}
            </div>
            <p className="onb__sub">{t('onboarding.capExample')}</p>
            <Button variant="primary" size="md" onClick={() => setStep(2)}>
              {t('onboarding.next')}
            </Button>
          </section>
        ) : null}

        {step === 2 ? (
          <section className="onb__beat">
            <h1 className="onb__title" id="onb-title">
              {t('onboarding.modeTitle')}
            </h1>
            <div className="onb__modes" role="radiogroup" aria-label={t('onboarding.modeTitle')}>
              {(['standard', 'pro'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  className={`onb__mode${mode === value ? ' onb__mode--picked' : ''}`}
                  onClick={() => setMode(value)}
                  onDoubleClick={() => finish(value)}
                >
                  <span className="onb__modename">{t(value === 'standard' ? 'onboarding.mode.standard' : 'onboarding.mode.pro')}</span>
                  <span className="onb__modedesc">{t(value === 'standard' ? 'onboarding.mode.standardDesc' : 'onboarding.mode.proDesc')}</span>
                  {mode === value ? <Icon name="i-check" size={14} /> : null}
                </button>
              ))}
            </div>
            <p className="onb__trust">{t('onboarding.modeSwitchHint')}</p>
            <Button variant="primary" size="md" onClick={() => finish(mode)}>
              {t(mode === 'standard' ? 'onboarding.beginStandard' : 'onboarding.beginPro')}
            </Button>
          </section>
        ) : null}
      </div>

      <div className="onb__dots" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <span key={index} className={`onb__dot${index === step ? ' onb__dot--on' : ''}`} />
        ))}
      </div>
    </div>
  );
}
