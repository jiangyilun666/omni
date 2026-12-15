/**
 * Shared building blocks for the settings sections.
 *
 * Settings is a long form, not a dashboard: one label + explanation on the left,
 * one control on the right, grouped in cards. Keeping that shape in one place is
 * what stops sixteen sections from drifting apart.
 */
import type { ReactNode } from 'react';
import { useT } from '../../../core/i18n';
import { Badge, Card, SectionHeader, Switch } from '../../../design/ui';
import { Icon } from '../../../design/Icon';

export function SettingRow({
  label,
  description,
  children,
  htmlFor,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}) {
  /* A <label> without `for` is a dangling label: pair it with an id when the
     control needs one, otherwise keep the text as a plain span. */
  const labelNode = htmlFor ? (
    <label className="setrow__label" htmlFor={htmlFor}>
      {label}
    </label>
  ) : (
    <span className="setrow__label">{label}</span>
  );
  return (
    <div className="setrow">
      <div className="setrow__text">
        {labelNode}
        {description ? <p className="setrow__desc">{description}</p> : null}
      </div>
      <div className="setrow__control">{children}</div>
    </div>
  );
}

/**
 * A Switch for use inside a SettingRow.
 *
 * The row already prints the label, so the Switch's own label is rendered
 * screen-reader-only: printing it again doubled every row ("Enable notifications"
 * once as the row title and once beside the track) and made the card look cramped.
 */
export function RowSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Switch
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      label={<span className="sr-only">{label}</span>}
    />
  );
}

export function Section({
  titleKey,
  descKey,
  actions,
  children,
}: {
  titleKey: string;
  descKey?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <section className="settings-section">
      <SectionHeader title={t(titleKey)} description={descKey ? t(descKey) : undefined} actions={actions} />
      <div className="stack row-gap-4">{children}</div>
    </section>
  );
}

export function Block({ children, title }: { children: ReactNode; title?: ReactNode }) {
  return (
    <Card padded className="settings-block">
      {title ? <div className="settings-block__title">{title}</div> : null}
      <div className="stack row-gap-3">{children}</div>
    </Card>
  );
}

/** Marks an affordance that does not perform real I/O in this build. */
export function SimulatedBadge({ labelKey = 'settings.simulated' }: { labelKey?: string }) {
  const t = useT();
  return (
    <Badge tone="warn">
      <Icon name="i-help" size={11} />
      {t(labelKey)}
    </Badge>
  );
}

export function PostV1Badge() {
  const t = useT();
  return (
    <Badge tone="neutral">
      <Icon name="i-clock" size={11} />
      {t('nav.postV1')}
    </Badge>
  );
}
