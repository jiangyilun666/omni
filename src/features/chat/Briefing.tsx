/**
 * "新人须知" — the must-know briefing, rendered as a calm structured card.
 *
 * This is deterministic product truth (no model needed): what Omni is, how it works,
 * when it asks for approval, where data lives, what it can do, how to make it smarter,
 * and two shortcuts. It is offered from the empty state as one of the "先聊聊" chips.
 */
import { useT } from '../../core/i18n';
import { Icon, type IconId } from '../../design/Icon';

const SECTIONS: { icon: IconId; titleKey: string; bodyKey: string }[] = [
  { icon: 'i-sparkle', titleKey: 'chat.briefing.s1Title', bodyKey: 'chat.briefing.s1Body' },
  { icon: 'i-activity', titleKey: 'chat.briefing.s2Title', bodyKey: 'chat.briefing.s2Body' },
  { icon: 'i-shield', titleKey: 'chat.briefing.s3Title', bodyKey: 'chat.briefing.s3Body' },
  { icon: 'i-lock', titleKey: 'chat.briefing.s4Title', bodyKey: 'chat.briefing.s4Body' },
  { icon: 'i-zap', titleKey: 'chat.briefing.s5Title', bodyKey: 'chat.briefing.s5Body' },
  { icon: 'i-cpu', titleKey: 'chat.briefing.s6Title', bodyKey: 'chat.briefing.s6Body' },
  { icon: 'i-key', titleKey: 'chat.briefing.s7Title', bodyKey: 'chat.briefing.s7Body' },
];

export function BriefingCard() {
  const t = useT();
  return (
    <div className="briefing" role="group" aria-label={t('chat.briefing.title')}>
      <div className="briefing__head">
        <span className="briefing__badge" aria-hidden="true">
          <Icon name="i-command" size={13} />
        </span>
        <span className="briefing__title">{t('chat.briefing.title')}</span>
      </div>
      <ul className="briefing__list">
        {SECTIONS.map((section) => (
          <li className="briefing__row" key={section.titleKey}>
            <span className="briefing__icon" aria-hidden="true">
              <Icon name={section.icon} size={14} />
            </span>
            <span className="briefing__text">
              <span className="briefing__rowtitle">{t(section.titleKey)}</span>
              <span className="briefing__rowbody">{t(section.bodyKey)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
