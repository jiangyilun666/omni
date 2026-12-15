/**
 * Step 0 of onboarding: language.
 *
 * It runs *after* the boot splash, never before — the brand beat is the first thing a
 * person should see, and a choice screen in front of it would make the animation read as a
 * loading mask. This screen writes exactly one thing (`settings.locale`) and touches
 * nothing else: no `appMode`, no onboarding flags. If it misbehaves, Esc leaves it.
 */
import { useEffect, useRef } from 'react';
import { useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { Icon } from '../../design/Icon';

const LANGUAGES = [
  { id: 'en' as const, native: 'English', latin: 'English' },
  { id: 'zh' as const, native: '简体中文', latin: 'Simplified Chinese' },
];

export function LocaleStep({ onDone }: { onDone: () => void }) {
  const store = useStore();
  const t = useT();
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Keyboard path: the first language is focused on open, so Tab/Enter work immediately.
    firstRef.current?.focus();
  }, []);

  useEffect(() => {
    const skip = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', skip);
    return () => window.removeEventListener('keydown', skip);
  }, [onDone]);

  return (
    <div className="locale" role="dialog" aria-modal="true" aria-labelledby="locale-title">
      <button type="button" className="locale__skip" onClick={onDone}>
        {t('onboarding.skip')}
        <kbd>Esc</kbd>
      </button>

      <div className="locale__inner">
        <h1 className="locale__title" id="locale-title">
          {t('locale.chooseEnglish')}
        </h1>
        <p className="locale__sub">{t('locale.chooseChinese')}</p>

        <ul className="locale__list">
          {LANGUAGES.map((language, index) => (
            <li key={language.id}>
              <button
                type="button"
                ref={index === 0 ? firstRef : undefined}
                className={`locale__option${store.state.settings.locale === language.id ? ' locale__option--current' : ''}`}
                onClick={() => {
                  // Switching is immediate and global: the whole surface re-renders in the
                  // chosen language, which is the cheapest possible proof that it worked.
                  store.setLocale(language.id);
                  onDone();
                }}
              >
                <span className="locale__native">{language.native}</span>
                <span className="locale__latin">{language.latin}</span>
                {store.state.settings.locale === language.id ? <Icon name="i-check" size={14} /> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
