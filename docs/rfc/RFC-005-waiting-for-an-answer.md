# RFC-005 — Waiting for an answer: `awaitingInput` in the task machine

Status: proposed (accepted for implementation)
Applies to: §2.5.2 task lifecycle machine, chat clarification UX

## Problem

The planner can need information before a plan is safe to build — a request like
"帮我看看" has no object, and a model planner may explicitly ask a question. Until now
there was no place for that question: a task either produced a plan immediately or
failed. Clarification requests from the planner were invisible to the user, so the only
possible answers were a guessed plan or a guessed error.

## Extension

One new state, `awaitingInput` (等待回答), and five edges:

| Edge | Why |
| --- | --- |
| `planning → awaitingInput` (`clarify`) | the planner asks before it can continue; no step runs, no approval is raised |
| `awaitingInput → planning` (`answer`) | the user answers; the answer is appended to the prompt and the planner runs again |
| `awaitingInput → cancelled` (`cancel`) | the user gives up; a waiting task must be cancellable |
| `awaitingInput → paused` (`estop`) | emergency stop freezes every active task, question included |
| `paused → awaitingInput` (`resume`) | resuming a paused question returns to the question (`prePauseState = awaitingInput`), preserving the pending questions |

Properties:

- `awaitingInput` is an **active** status (the employee is occupied; quit prompts and
  e-stop see it), and it never times out by itself — the question waits for the user.
- Clarification runs **before** any plan, permission check, or approval. It does not
  execute a step, and it is not an approval decision.
- The questions and the answers are written to the transcript (user-visible, replayable)
  and to the audit log (`task.clarify`, `task.clarify.answer`).

## Retiring this extension

This RFC amends §2.5.2 (task lifecycle). Once the design document gains the
等待回答 state and its edges, the five `RFC-005 §A1` markers in `registry.ts` can be
removed from the extension list.
