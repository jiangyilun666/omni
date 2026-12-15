/**
 * The clarification card (RFC-005).
 *
 * A task in `awaitingInput` shows the planner's questions here — in the main window and in
 * the mini window alike. The user answers with an option chip or free text; the answer is
 * written to the transcript, the task returns to `planning`, and the plan/approval flow
 * continues. Nothing executes and no approval is raised while this card is waiting.
 */
import { useState } from 'react';
import { useT } from '../../core/i18n';
import { Button, Input } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';

export function ClarifyCard({ taskId }: { taskId: string }) {
  const store = useStore();
  const t = useT();
  const task = useAppState((state) => state.tasks.find((entry) => entry.id === taskId));
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  if (!task || task.status !== 'awaitingInput' || !task.questions || task.questions.length === 0) return null;
  const questions = task.questions;
  const complete = questions.every((question) => (answers[question.id] ?? '').trim().length > 0);

  const submit = () => {
    if (!complete || submitting) return;
    setSubmitting(true);
    const ok = store.answerClarification(
      task.id,
      questions.map((question) => answers[question.id] ?? ''),
    );
    setSubmitting(false);
    if (ok) setAnswers({});
  };

  return (
    <div className="clarify" role="group" aria-label={t('chat.clarify.waiting')}>
      <div className="clarify__head">
        <Icon name="i-help" size={13} />
        <span>{t('chat.clarify.waiting')}</span>
      </div>
      {questions.map((question) => (
        <div className="clarify__q" key={question.id}>
          <p className="clarify__text">{question.text}</p>
          {question.options && question.options.length > 0 ? (
            <div className="clarify__options">
              {question.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chat-action${answers[question.id] === option ? ' chat-action--picked' : ''}`}
                  aria-pressed={answers[question.id] === option}
                  onClick={() => setAnswers((current) => ({ ...current, [question.id]: option }))}
                >
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <Input
            className="clarify__input"
            value={answers[question.id] ?? ''}
            placeholder={t('chat.clarify.placeholder')}
            aria-label={question.text}
            onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
        </div>
      ))}
      <div className="clarify__foot">
        <Button variant="primary" size="sm" disabled={!complete || submitting} onClick={submit}>
          {t('chat.clarify.submit')}
        </Button>
      </div>
    </div>
  );
}
