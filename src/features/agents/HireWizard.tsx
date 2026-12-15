/**
 * §6.5 hire wizard — four steps, and nothing is granted until Finish.
 *
 * Step order is deliberate: skills first, permissions derived from them second,
 * so a user can never hand an employee a capability no skill needs. Each step
 * validates before Next unlocks, and the reason is printed next to the footer
 * instead of a silently disabled button.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, Field, Input, Modal, Textarea, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import {
  BASELINE_PERMISSIONS,
  actionLabel,
  formatSchedule,
  groupPermissions,
  permissionsOfSkills,
  withBaseline,
} from './agent-model';

const STEP_COUNT = 4;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export function HireWizard({
  open,
  onClose,
  onHired,
}: {
  open: boolean;
  onClose: () => void;
  onHired?: (agentId: string) => void;
}) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const skills = useAppState((state) => state.skills);

  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [persona, setPersona] = useState('');
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [granted, setGranted] = useState<string[]>([...BASELINE_PERMISSIONS]);
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('18:00');

  const nameId = useId();
  const roleId = useId();
  const personaId = useId();
  const startId = useId();
  const endId = useId();

  const skillKey = skillIds.join('|');
  const derived = useMemo(() => withBaseline(permissionsOfSkills(skillIds, skills)), [skillKey, skills]);

  // Permissions always follow the selected skills; the user then prunes them.
  useEffect(() => {
    setGranted(derived);
  }, [derived]);

  // Reopening always starts at step 1 (typed values are kept as a draft, but a
  // stale step index would drop the user into step 4 of a form they forgot).
  useEffect(() => {
    if (!open) setStep(0);
  }, [open]);

  const groups = useMemo(() => groupPermissions(derived), [derived]);

  const identityValid =
    name.trim().length > 0 && name.trim().length <= 40 && role.trim().length > 0 && role.trim().length <= 60 && persona.length <= 400;
  const skillsValid = skillIds.length > 0;
  const permissionsValid = granted.length > 0;
  const scheduleValid = days.length > 0 && start < end;
  const stepValid = [identityValid, skillsValid, permissionsValid, scheduleValid][step] ?? false;

  function reset() {
    setStep(0);
    setName('');
    setRole('');
    setPersona('');
    setSkillIds([]);
    setGranted([...BASELINE_PERMISSIONS]);
    setDays([0, 1, 2, 3, 4]);
    setStart('09:00');
    setEnd('18:00');
  }

  function toggleSkill(skillId: string) {
    setSkillIds((previous) =>
      previous.includes(skillId) ? previous.filter((entry) => entry !== skillId) : [...previous, skillId],
    );
  }

  function togglePermission(permission: string) {
    setGranted((previous) =>
      previous.includes(permission) ? previous.filter((entry) => entry !== permission) : [...previous, permission],
    );
  }

  function toggleDay(day: number) {
    setDays((previous) => (previous.includes(day) ? previous.filter((entry) => entry !== day) : [...previous, day]));
  }

  function finish() {
    if (!(identityValid && skillsValid && permissionsValid && scheduleValid)) return;
    const finalName = name.trim();
    const id = store.hireAgent({
      name: finalName,
      role: role.trim(),
      roleKey: 'agents.custom.role',
      persona: persona.trim(),
      skills: skillIds,
      permissions: granted,
      schedule: formatSchedule(days, start, end),
    });
    toast.push({ message: t('agents.toast.hired', { name: finalName }), tone: 'success' });
    reset();
    onClose();
    onHired?.(id);
  }

  const stepLabels = [
    t('agents.wizard.step.identity'),
    t('agents.wizard.step.skills'),
    t('agents.wizard.step.permissions'),
    t('agents.wizard.step.schedule'),
  ];

  const invalidReason = stepValid
    ? null
    : step === 0
      ? name.trim().length === 0 || name.length > 40
        ? t('agents.wizard.nameError')
        : t('agents.wizard.roleError')
      : step === 1
        ? t('agents.wizard.skillsError')
        : step === 2
          ? t('agents.wizard.permEmpty')
          : days.length === 0
            ? t('agents.wizard.daysError')
            : t('agents.wizard.scheduleError');

  const uninstalledSelected = skillIds.filter((id) => !(skills.find((skill) => skill.id === id)?.installed ?? false));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('agents.wizard.title')}
      description={t('agents.wizard.desc')}
      footer={
        <>
          <span className="grow fs-tag subtle">
            {t('agents.wizard.stepOf', { n: step + 1, total: STEP_COUNT })}
          </span>
          <Button variant="ghost" onClick={() => (step === 0 ? onClose() : setStep(step - 1))}>
            {step === 0 ? t('agents.wizard.close') : t('common.back')}
          </Button>
          {step < STEP_COUNT - 1 ? (
            <Button variant="primary" iconRight="i-arrow-right" disabled={!stepValid} onClick={() => setStep(step + 1)}>
              {t('common.next')}
            </Button>
          ) : (
            <Button variant="primary" icon="i-check" disabled={!stepValid} onClick={finish}>
              {t('agents.wizard.done')}
            </Button>
          )}
        </>
      }
    >
      <div className="wiz">
        <nav className="wiz-steps" aria-label={t('agents.wizard.stepLabel')}>
          {stepLabels.map((label, index) => {
            const done = index < step;
            const active = index === step;
            return (
              <button
                key={label}
                type="button"
                className={`wiz-step${active ? ' wiz-step--active' : ''}${done ? ' wiz-step--done' : ''}`}
                aria-current={active ? 'step' : undefined}
                disabled={!done}
                onClick={() => {
                  if (done) setStep(index);
                }}
              >
                <span className="wiz-step__num" aria-hidden>
                  {done ? <Icon name="i-check" size={11} /> : index + 1}
                </span>
                {label}
              </button>
            );
          })}
        </nav>

        <div className="wiz-body">
          {step === 0 ? (
            <>
              <Field label={t('agents.wizard.name')} hint={t('agents.wizard.nameHint')} htmlFor={nameId} required>
                <Input id={nameId} value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field label={t('agents.wizard.role')} hint={t('agents.wizard.roleHint')} htmlFor={roleId} required>
                <Input id={roleId} value={role} maxLength={60} onChange={(event) => setRole(event.target.value)} />
              </Field>
              <Field
                label={t('agents.wizard.persona')}
                hint={t('agents.wizard.personaHint', { n: persona.length })}
                htmlFor={personaId}
              >
                <Textarea
                  id={personaId}
                  value={persona}
                  maxLength={400}
                  rows={4}
                  onChange={(event) => setPersona(event.target.value)}
                />
              </Field>
            </>
          ) : null}

          {step === 1 ? (
            <>
              <p className="wiz-note">{t('agents.wizard.skillsHint')}</p>
              <div className="wiz-skills">
                {skills.map((skill) => {
                  const selected = skillIds.includes(skill.id);
                  return (
                    <div className="wiz-skill-wrap" key={skill.id}>
                      <button
                        type="button"
                        className={`wiz-skill${selected ? ' wiz-skill--selected' : ''}`}
                        aria-pressed={selected}
                        title={skill.permissions.join(' · ')}
                        onClick={() => toggleSkill(skill.id)}
                      >
                        {selected ? <Icon name="i-check" size={13} /> : null}
                        {skill.name}
                        <span className="wiz-skill__count">{t('agents.wizard.skillPerms', { n: skill.permissions.length })}</span>
                      </button>
                      {!skill.installed ? (
                        <span className="wiz-skill__warn">
                          <Icon name="i-alert" size={11} />
                          {t('agents.wizard.notInstalled')}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {skillIds.length > 0 ? (
                <div className="stack" style={{ gap: 0 }}>
                  {skillIds.map((skillId) => {
                    const skill = skills.find((entry) => entry.id === skillId);
                    return (
                      <div className="wiz-summary-row" key={skillId}>
                        <span className="fw-500" style={{ minWidth: 130 }}>
                          {skill?.name ?? skillId}
                        </span>
                        <span className="grow mono subtle">{skill?.permissions.join(' · ') ?? '—'}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="wiz-error">
                  <Icon name="i-alert" size={12} />
                  {t('agents.wizard.skillsError')}
                </div>
              )}
              {uninstalledSelected.length > 0 ? (
                <p className="wiz-note">{t('agents.wizard.notInstalledNote')}</p>
              ) : null}
            </>
          ) : null}

          {step === 2 ? (
            <>
              <p className="wiz-note">{t('agents.wizard.permIntro')}</p>
              <div className="row between wrap" style={{ gap: 'var(--sp-2)' }}>
                <span className="fs-xs subtle">
                  {t('agents.wizard.permCount', { granted: granted.length, total: derived.length })}
                </span>
                <span className="row" style={{ gap: 6 }}>
                  <Button size="sm" variant="ghost" onClick={() => setGranted(derived)}>
                    {t('agents.wizard.permGrantAll')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setGranted([...BASELINE_PERMISSIONS])}>
                    {t('agents.wizard.permGrantNone')}
                  </Button>
                </span>
              </div>
              {derived.length === 0 ? (
                <p className="wiz-note">{t('agents.wizard.permEmpty')}</p>
              ) : (
                <div className="wiz-perms">
                  <div className="wiz-permgroup">
                    <div className="wiz-permgroup__head">
                      <span>{t('agents.wizard.permBaseline')}</span>
                      <Badge tone="neutral">{BASELINE_PERMISSIONS.length}</Badge>
                    </div>
                    <div className="wiz-permgroup__body">
                      {BASELINE_PERMISSIONS.map((permission) => (
                        <div className="wiz-perm" key={permission}>
                          <Checkbox
                            checked
                            disabled
                            onChange={() => undefined}
                            label={<span className="wiz-perm__label">{actionLabel(permission, t)}</span>}
                          />
                          <span className="wiz-perm__code" title={permission}>
                            {permission}
                          </span>
                        </div>
                      ))}
                      <p className="wiz-note" style={{ margin: 0, padding: '2px 6px' }}>
                        {t('agents.wizard.permBaselineNote')}
                      </p>
                    </div>
                  </div>
                  {groups.map((group) => {
                    const items = group.items.filter((permission) => !BASELINE_PERMISSIONS.includes(permission));
                    if (items.length === 0) return null;
                    return (
                      <div className="wiz-permgroup" key={group.service}>
                        <div className="wiz-permgroup__head">
                          <span>{(() => { const key = `service.${group.service}`; const v = t(key); return v !== key ? v : group.label; })()}</span>
                          <Badge tone={items.every((item) => granted.includes(item)) ? 'accent' : 'neutral'}>
                            {items.filter((item) => granted.includes(item)).length}/{items.length}
                          </Badge>
                        </div>
                        <div className="wiz-permgroup__body">
                          {items.map((permission) => (
                            <div className="wiz-perm" key={permission}>
                              <Checkbox
                                checked={granted.includes(permission)}
                                onChange={() => togglePermission(permission)}
                                label={<span className="wiz-perm__label">{actionLabel(permission, t)}</span>}
                              />
                              <span className="wiz-perm__code" title={permission}>
                                {permission}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}

          {step === 3 ? (
            <>
              <p className="wiz-note">{t('agents.wizard.scheduleIntro')}</p>
              <div className="wiz-times">
                <Field label={t('agents.wizard.start')} htmlFor={startId}>
                  <Input id={startId} type="time" value={start} onChange={(event) => setStart(event.target.value)} />
                </Field>
                <Field label={t('agents.wizard.end')} htmlFor={endId}>
                  <Input id={endId} type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
                </Field>
                <div className="stack" style={{ gap: 6 }}>
                  <span className="field__label">{t('agents.wizard.days')}</span>
                  <div className="wiz-days">
                    {ALL_DAYS.map((day) => {
                      const on = days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`wiz-day${on ? ' wiz-day--on' : ''}`}
                          aria-pressed={on}
                          onClick={() => toggleDay(day)}
                        >
                          {t(`agents.wizard.day.${DAY_KEYS[day] ?? 'mon'}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              {start >= end ? (
                <div className="wiz-error">
                  <Icon name="i-alert" size={12} />
                  {t('agents.wizard.scheduleError')}
                </div>
              ) : null}
              {days.length === 0 ? (
                <div className="wiz-error">
                  <Icon name="i-alert" size={12} />
                  {t('agents.wizard.daysError')}
                </div>
              ) : null}
              <div className="wiz-summary">
                <span className="fw-600" style={{ color: 'var(--text)' }}>
                  {t('agents.wizard.summary')}
                </span>
                <span>{t('agents.wizard.summaryIdentity', { name: name.trim() || '—', role: role.trim() || '—' })}</span>
                <span>
                  {t('agents.wizard.summaryLine', {
                    skills: skillIds.length,
                    perms: granted.length,
                    schedule: formatSchedule(days, start, end),
                  })}
                </span>
                <span>{t('agents.wizard.dutyNote')}</span>
              </div>
            </>
          ) : null}
        </div>

        {invalidReason ? (
          <div className="wiz-error" role="status">
            <Icon name="i-alert" size={12} />
            {invalidReason}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
