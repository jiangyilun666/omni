/**
 * Omni UI primitives.
 *
 * Features must compose from these instead of inventing local styles, so the
 * visual language stays identical across the fifteen-plus surfaces (§5.5).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconId } from './Icon';

/* ------------------------------------------------------------------ button */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost' | 'text';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconId;
  iconRight?: IconId;
  block?: boolean;
  loading?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconRight,
  block,
  loading,
  children,
  className,
  disabled,
  ...rest
}: ButtonProps) {
  const iconSize = size === 'sm' ? 13 : 15;
  return (
    <button
      type="button"
      className={[
        'btn',
        `btn--${variant}`,
        size !== 'md' ? `btn--${size}` : '',
        block ? 'btn--block' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="btn__spinner" aria-hidden /> : null}
      {!loading && icon ? <Icon name={icon} size={iconSize} /> : null}
      {children}
      {iconRight ? <Icon name={iconRight} size={iconSize} /> : null}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconId;
  /** Required: icon-only controls must always announce themselves. */
  label: string;
  size?: 'sm' | 'md';
  tone?: 'default' | 'danger' | 'active';
}

export function IconButton({
  icon,
  label,
  size = 'md',
  tone = 'default',
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={[
        'iconbtn',
        size === 'sm' ? 'iconbtn--sm' : '',
        tone === 'danger' ? 'iconbtn--danger' : '',
        tone === 'active' ? 'iconbtn--active' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 15 : 17} />
    </button>
  );
}

/* ------------------------------------------------------------------- field */

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  required,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <div className="field">
      {label ? (
        <label className="field__label" htmlFor={htmlFor}>
          {label}
          {required ? <span className="danger-text"> *</span> : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <span className="field__error">
          <Icon name="i-alert" size={12} />
          {error}
        </span>
      ) : hint ? (
        <span className="field__hint">{hint}</span>
      ) : null}
    </div>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement> & { inputSize?: 'sm' | 'md' }) {
  const { inputSize = 'md', className, ...rest } = props;
  return <input className={['input', inputSize === 'sm' ? 'input--sm' : '', className ?? ''].filter(Boolean).join(' ')} {...rest} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className, ...rest } = props;
  return <textarea className={['textarea', className ?? ''].filter(Boolean).join(' ')} {...rest} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { className, children, ...rest } = props;
  return (
    <select className={['select', className ?? ''].filter(Boolean).join(' ')} {...rest}>
      {children}
    </select>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
}) {
  return (
    <div className="input-search">
      <span className="input-search__icon">
        <Icon name="i-search" size={15} />
      </span>
      <input
        className="input"
        type="search"
        value={value}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
  id,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
}) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <label className="switch" htmlFor={inputId}>
      <input
        id={inputId}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch__track" aria-hidden>
        <span className="switch__thumb" />
      </span>
      <span className="switch__label">
        {label}
        {description ? <span className="field__hint" style={{ display: 'block', marginTop: 2 }}>{description}</span> : null}
      </span>
    </label>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  indeterminate,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  indeterminate?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  return (
    <label className="checkbox" onClick={(e) => e.stopPropagation()}>
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={typeof label === 'string' ? label : undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label ? <span style={{ fontSize: 'var(--fs-sm)' }}>{label}</span> : null}
    </label>
  );
}

/* ------------------------------------------------------------------ status */

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger' | 'outline';

export function Badge({
  tone = 'neutral',
  children,
  title,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span className={`badge badge--${tone}${className ? ` ${className}` : ''}`} title={title}>
      {children}
    </span>
  );
}

export type RiskLevel = 'low' | 'medium' | 'high';

const riskLabels: Record<RiskLevel, string> = { low: 'Low', medium: 'Medium', high: 'High' };
const riskLabelsZh: Record<RiskLevel, string> = { low: '低', medium: '中', high: '高' };

/**
 * Risk is never conveyed by colour alone (§5.2 / §9.5): the chip always pairs a
 * colour with a shaped icon and a text label.
 */
export function RiskChip({
  level,
  lang = 'en',
  compact,
}: {
  level: RiskLevel;
  lang?: 'en' | 'zh';
  compact?: boolean;
}) {
  const text = lang === 'zh' ? riskLabelsZh[level] : riskLabels[level];
  const icon: IconId = level === 'high' ? 'i-alert' : level === 'medium' ? 'i-shield' : 'i-check';
  return (
    <span className={`risk-chip risk-chip--${level}`} title={`Risk: ${text}`}>
      <Icon name={icon} size={11} />
      {compact ? null : text}
    </span>
  );
}

export type Reversibility = 'reversible' | 'compensable' | 'irreversible';

export function ReversibilityTag({
  kind,
  lang = 'en',
}: {
  kind: Reversibility;
  lang?: 'en' | 'zh';
}) {
  const map: Record<Reversibility, { en: string; zh: string; icon: IconId; tone: BadgeTone }> = {
    reversible: { en: 'Undoable', zh: '可撤销', icon: 'i-undo', tone: 'success' },
    compensable: { en: 'Compensable', zh: '可补偿', icon: 'i-refresh', tone: 'warn' },
    irreversible: { en: 'Irreversible', zh: '不可逆', icon: 'i-lock', tone: 'danger' },
  };
  const entry = map[kind];
  return (
    <Badge tone={entry.tone} className={`reversibility--${kind}`} title={kind === 'irreversible' ? 'Cannot be undone' : undefined}>
      <Icon name={entry.icon} size={11} />
      {lang === 'zh' ? entry.zh : entry.en}
    </Badge>
  );
}

export type DotTone = 'idle' | 'working' | 'duty' | 'error' | 'offline';

export function StatusDot({ tone, label }: { tone: DotTone; label?: string }) {
  return (
    <span className="status">
      <span className={`dot dot--${tone}`} aria-hidden />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export function Progress({
  value,
  tone = 'accent',
  label,
}: {
  value: number;
  tone?: 'accent' | 'success' | 'danger';
  label?: string;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div
        className={`progress__fill${tone !== 'accent' ? ` progress__fill--${tone}` : ''}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------- layout */

export function Card({
  children,
  padded,
  interactive,
  className,
  style,
  onClick,
  as,
}: {
  children: ReactNode;
  padded?: boolean;
  interactive?: boolean;
  className?: string;
  style?: CSSProperties;
  onClick?: () => void;
  as?: 'div' | 'button' | 'section' | 'li';
}) {
  const Tag = (as ?? (interactive ? 'button' : 'div')) as 'div';
  return (
    <Tag
      className={[
        'card',
        padded ? 'card--padded' : '',
        interactive ? 'card--interactive' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      onClick={onClick}
      {...(interactive ? { type: 'button' } : {})}
    >
      {children}
    </Tag>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
  level = 2,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  level?: 1 | 2;
}) {
  return (
    <header className="sechead">
      <div>
        {level === 1 ? <h1 className="sechead__title">{title}</h1> : <h2 className="sechead__title">{title}</h2>}
        {description ? <p className="sechead__desc">{description}</p> : null}
      </div>
      {actions ? <div className="sechead__actions">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  icon = 'i-inbox',
  title,
  description,
  action,
}: {
  icon?: IconId;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty__icon">
        <Icon name={icon} size={20} />
      </span>
      <div className="empty__title">{title}</div>
      {description ? <p className="empty__desc">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({
  width = '100%',
  height = 12,
  style,
}: {
  width?: number | string;
  height?: number | string;
  style?: CSSProperties;
}) {
  return <div className="skel" style={{ width, height, ...style }} aria-hidden />;
}

export function Avatar({
  name,
  size = 32,
  square,
  tone,
}: {
  name: string;
  size?: number;
  square?: boolean;
  tone?: string;
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  const hue = hashHue(name);
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: Math.max(10, Math.round(size * 0.36)),
    background: tone ?? `hsl(${hue} 34% 94%)`,
    color: `hsl(${hue} 42% 30%)`,
  };
  return (
    <span className={`avatar${square ? ' avatar--sq' : ''}`} style={style} aria-hidden>
      {initials || '?'}
    </span>
  );
}

function hashHue(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) h = (h * 31 + input.charCodeAt(i)) % 360;
  return h;
}

export function Chip({
  children,
  icon,
  selected,
  onClick,
}: {
  children: ReactNode;
  icon?: IconId;
  selected?: boolean;
  onClick?: () => void;
}) {
  return (
    <button type="button" className={`chip${selected ? ' chip--selected' : ''}`} onClick={onClick}>
      {icon ? <Icon name={icon} size={13} /> : null}
      {children}
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Divider({ vertical }: { vertical?: boolean }) {
  return <hr className={vertical ? 'divider divider--v' : 'divider'} />;
}

export function Alert({
  tone = 'info',
  title,
  children,
  action,
  icon,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'success';
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: IconId;
}) {
  const fallback: Record<string, IconId> = {
    info: 'i-help',
    warn: 'i-alert',
    danger: 'i-alert',
    success: 'i-check',
  };
  return (
    <div className={`alert alert--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="alert__icon">
        <Icon name={icon ?? fallback[tone] ?? 'i-help'} size={16} />
      </span>
      <div className="grow">
        {title ? <div className="alert__title">{title}</div> : null}
        {children}
      </div>
      {action ? <div style={{ flex: 'none' }}>{action}</div> : null}
    </div>
  );
}

/* -------------------------------------------------------------------- modal */

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  labelledBy,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  labelledBy?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const focusable = panelRef.current?.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      focusable?.focus();
    }, 0);
    return () => {
      window.clearTimeout(t);
      restoreRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = panelRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!nodes || nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`modal${size !== 'md' ? ` modal--${size}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? titleId}
      >
        <div className="modal__head">
          <div className="grow">
            <div className="modal__title" id={titleId}>
              {title}
            </div>
            {description ? <div className="modal__desc">{description}</div> : null}
          </div>
          <IconButton icon="i-x" label="Close" size="sm" onClick={onClose} />
        </div>
        {children ? <div className="modal__body">{children}</div> : null}
        {footer ? <div className="modal__foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ popover */

export interface MenuItemSpec {
  id: string;
  label: string;
  icon?: IconId;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
  onSelect: () => void;
}

export function Dropdown({
  trigger,
  items,
  align = 'end',
  label,
  icon = 'i-more',
}: {
  trigger?: ReactNode;
  items: (MenuItemSpec | 'separator')[];
  align?: 'start' | 'end';
  label?: string;
  icon?: IconId;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const place = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 200;
    const left = align === 'end' ? Math.max(8, rect.right - width) : rect.left;
    setPos({ top: rect.bottom + 6, left });
  }, [align]);

  useEffect(() => {
    if (!open) return;
    place();
    const onDoc = (e: MouseEvent) => {
      if (!anchorRef.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        anchorRef.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  return (
    <div ref={anchorRef} style={{ display: 'inline-flex' }}>
      <div onClick={() => setOpen((v) => !v)} role="presentation">
        {trigger ?? <IconButton icon={icon} label={label ?? 'More actions'} aria-haspopup="menu" aria-expanded={open} />}
      </div>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              className="popover"
              role="menu"
              style={{ top: pos.top, left: pos.left, width: 208 }}
            >
              {items.map((item, index) =>
                item === 'separator' ? (
                  <div className="menu-sep" key={`sep-${index}`} />
                ) : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    className={`menu-item${item.danger ? ' menu-item--danger' : ''}`}
                    onClick={() => {
                      setOpen(false);
                      item.onSelect();
                    }}
                  >
                    {item.icon ? <Icon name={item.icon} size={15} /> : null}
                    <span className="grow truncate">{item.label}</span>
                    {item.hint ? <span className="fs-tag text-3">{item.hint}</span> : null}
                  </button>
                ),
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/* --------------------------------------------------------------------- tabs */

export interface TabSpec {
  id: string;
  label: string;
  count?: number;
  icon?: IconId;
}

export function Tabs({
  tabs,
  value,
  onChange,
}: {
  tabs: TabSpec[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          className={`tab${tab.id === value ? ' tab--active' : ''}`}
          onClick={() => onChange(tab.id)}
        >
          {tab.icon ? <Icon name={tab.icon} size={14} /> : null}
          {tab.label}
          {typeof tab.count === 'number' ? <span className="tab__count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string; icon?: IconId }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={opt.value === value}
          className={`segmented__item${opt.value === value ? ' segmented__item--active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon ? <Icon name={opt.icon} size={13} /> : null}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ tooltip */

export function Tooltip({
  label,
  children,
  side = 'top',
}: {
  label: string;
  children: ReactElement;
  side?: 'top' | 'bottom';
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const show = () => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({
      top: side === 'top' ? rect.top - 30 : rect.bottom + 6,
      left: rect.left + rect.width / 2,
    });
  };

  return (
    <span ref={ref} onMouseEnter={show} onFocus={show} onMouseLeave={() => setPos(null)} onBlur={() => setPos(null)} style={{ display: 'inline-flex' }}>
      {children}
      {pos
        ? createPortal(
            <div className="tooltip" style={{ top: pos.top, left: pos.left, transform: 'translateX(-50%)' }} role="tooltip">
              {label}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

/* -------------------------------------------------------------------- toast */

export interface ToastSpec {
  id: string;
  message: ReactNode;
  tone?: 'neutral' | 'success' | 'danger' | 'warn';
  action?: { label: string; onAction: () => void };
  duration?: number;
}

interface ToastApi {
  push: (toast: Omit<ToastSpec, 'id'>) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastSpec[]>([]);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
    const handle = timers.current.get(id);
    if (handle) {
      window.clearTimeout(handle);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (toast: Omit<ToastSpec, 'id'>) => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-3), { ...toast, id }]);
      const duration = toast.duration ?? 3600;
      const handle = window.setTimeout(() => dismiss(id), duration);
      timers.current.set(id, handle);
      return id;
    },
    [dismiss],
  );

  useEffect(
    () => () => {
      for (const handle of timers.current.values()) window.clearTimeout(handle);
      timers.current.clear();
    },
    [],
  );

  const api = useMemo<ToastApi>(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-host" aria-live="polite" aria-atomic="false">
        {items.map((toast) => (
          <div className="toast" key={toast.id} role="status">
            <span
              className="toast__icon"
              style={{
                color:
                  toast.tone === 'danger'
                    ? 'var(--danger)'
                    : toast.tone === 'success'
                      ? 'var(--success)'
                      : toast.tone === 'warn'
                        ? 'var(--warn)'
                        : 'inherit',
              }}
            >
              <Icon
                name={
                  toast.tone === 'success'
                    ? 'i-check'
                    : toast.tone === 'danger'
                      ? 'i-alert'
                      : toast.tone === 'warn'
                        ? 'i-alert'
                        : 'i-sparkle'
                }
                size={15}
              />
            </span>
            <span className="toast__msg">{toast.message}</span>
            {toast.action ? (
              <button
                type="button"
                className="toast__action"
                onClick={() => {
                  toast.action?.onAction();
                  dismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <IconButton icon="i-x" label="Dismiss" size="sm" onClick={() => dismiss(toast.id)} style={{ color: 'inherit', opacity: 0.6 }} />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}

/* --------------------------------------------------------------------- misc */

export function KeyValue({ items }: { items: { k: ReactNode; v: ReactNode }[] }) {
  return (
    <dl className="kv">
      {items.map((item, i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt>{item.k}</dt>
          <dd>{item.v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const toast = useToast();
  return (
    <IconButton
      icon="i-copy"
      label={label}
      size="sm"
      onClick={() => {
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        toast.push({ message: 'Copied to clipboard', tone: 'success', duration: 1800 });
      }}
    />
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        border: '1.5px solid currentColor',
        borderTopColor: 'transparent',
        display: 'inline-block',
        animation: 'omni-spin 700ms linear infinite',
      }}
    />
  );
}
