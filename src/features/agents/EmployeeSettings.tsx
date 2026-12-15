/**
 * Per-employee settings (§6.5 menu → "Settings").
 *
 * Identity and schedule are editable through `store.updateAgent`. Skills and
 * permissions are shown read-only because changing them is a re-consent flow
 * (the hire wizard) rather than a field edit; the footer offers "Duplicate" so
 * the change is one click away instead of hidden.
 */
import { useEffect, useId, useState } from 'react';
import { localizeSkillById } from '../skills/builtin';
import type { Agent } from '../../core/types';
import { Button, Field, Input, Modal, Textarea, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { PermissionTags } from './PermissionTags';


interface Draft {
  name: string;
  role: string;
  persona: string;
  schedule: string;
}

const pick = (agent: Agent): Draft => ({
  name: agent.name,
  role: agent.role,
  persona: agent.persona,
  schedule: agent.schedule,
});

export function EmployeeSettings({
  agent,
  open,
  onClose,
}: {
  agent: Agent | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const skills = useAppState((state) => state.skills);
  const [draft, setDraft] = useState<Draft>(() => (agent ? pick(agent) : { name: '', role: '', persona: '', schedule: '' }));

  const nameId = useId();
  const roleId = useId();
  const personaId = useId();
  const scheduleId = useId();

  // Re-opening (or switching employee) always starts from the stored values.
  useEffect(() => {
    if (open && agent) setDraft(pick(agent));
  }, [open, agent?.id]);

  if (!agent) return null;

  const nameOk = draft.name.trim().length > 0 && draft.name.trim().length <= 40;
  const roleOk = draft.role.trim().length > 0 && draft.role.trim().length <= 60;
  const scheduleOk = draft.schedule.trim().length > 0 && draft.schedule.trim().length <= 60;
  const valid = nameOk && roleOk && scheduleOk;

  const reason = !nameOk
    ? t('agents.wizard.nameError')
    : !roleOk
      ? t('agents.wizard.roleError')
      : !scheduleOk
        ? t('agents.settings.scheduleError')
        : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('agents.settings.title', { name: agent.name })}
      description={t('agents.settings.desc')}
      footer={
        <>
          <span className="grow fs-tag subtle">{reason}</span>
          <Button
            variant="ghost"
            icon="i-copy"
            onClick={() => {
              const copyName = `${agent.name}${t('agents.copySuffix')}`;
              store.hireAgent({
                name: copyName,
                role: agent.role,
                roleKey: agent.roleKey,
                persona: agent.persona,
                skills: [...agent.skills],
                permissions: [...agent.permissions],
                schedule: agent.schedule,
              });
              toast.push({ message: t('agents.toast.duplicated', { name: copyName }), tone: 'success' });
              onClose();
            }}
          >
            {t('agents.profile.duplicate')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            icon="i-check"
            disabled={!valid}
            onClick={() => {
              store.updateAgent(agent.id, {
                name: draft.name.trim(),
                role: draft.role.trim(),
                persona: draft.persona.trim(),
                schedule: draft.schedule.trim(),
              });
              toast.push({ message: t('agents.toast.updated', { name: draft.name.trim() }), tone: 'success' });
              onClose();
            }}
          >
            {t('agents.settings.save')}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <div className="row" style={{ gap: 'var(--sp-3)', alignItems: 'flex-start' }}>
          <div className="grow">
            <Field label={t('agents.wizard.name')} htmlFor={nameId} required>
              <Input
                id={nameId}
                value={draft.name}
                maxLength={40}
                aria-invalid={!nameOk}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
          </div>
          <div className="grow">
            <Field label={t('agents.wizard.role')} htmlFor={roleId} required>
              <Input
                id={roleId}
                value={draft.role}
                maxLength={60}
                aria-invalid={!roleOk}
                onChange={(event) => setDraft({ ...draft, role: event.target.value })}
              />
            </Field>
          </div>
        </div>

        <Field
          label={t('agents.profile.schedule')}
          hint={t('agents.settings.scheduleHint')}
          htmlFor={scheduleId}
          required
        >
          <Input
            id={scheduleId}
            value={draft.schedule}
            maxLength={60}
            aria-invalid={!scheduleOk}
            onChange={(event) => setDraft({ ...draft, schedule: event.target.value })}
          />
        </Field>

        <Field label={t('agents.wizard.persona')} hint={t('agents.wizard.personaHint', { n: draft.persona.length })} htmlFor={personaId}>
          <Textarea
            id={personaId}
            value={draft.persona}
            rows={3}
            maxLength={400}
            onChange={(event) => setDraft({ ...draft, persona: event.target.value })}
          />
        </Field>

        {reason ? (
          <div className="wiz-error" role="status">
            <Icon name="i-alert" size={12} />
            {reason}
          </div>
        ) : null}

        <div className="stack" style={{ gap: 6 }}>
          <span className="field__label">{t('agents.profile.skills')}</span>
          <div className="wb-tags">
            {agent.skills.length === 0 ? (
              <span className="fs-tag subtle">{t('workbench.left.noSkills')}</span>
            ) : (
              agent.skills.map((skillId) => (
                <span className="tag" key={skillId} title={skillId}>
                  {localizeSkillById(skillId, skills, t)}
                </span>
              ))
            )}
          </div>
        </div>

        <div className="stack" style={{ gap: 6 }}>
          <span className="field__label">{t('agents.profile.permissions')}</span>
          <PermissionTags permissions={agent.permissions} max={agent.permissions.length} />
        </div>

        <p className="fs-tag subtle" style={{ margin: 0, lineHeight: 'var(--lh-normal)' }}>
          {t('agents.settings.readOnly')}
        </p>
      </div>
    </Modal>
  );
}
