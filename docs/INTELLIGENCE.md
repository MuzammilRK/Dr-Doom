# Victor Intelligence Core

Task work now follows one loop:

**Understand → Plan check → Execute → Verify → Correct → Final report**

The rules are in `electron/quality.cjs`. It is plain Node code with no Electron
import and no network call, so the app and the tests run the same file.

## What a task keeps

Each task record in `radha-data.json` now also stores:

| Field | What it holds |
| --- | --- |
| `spec` | The Task Specification: objective, requested outputs, constraints, people, delivery and missing items. |
| `planValidation` | The result of the plan check before any step runs. |
| `stages` | One status for each stage: understand, plan, execute, verify, correct, final. |
| `corrections` | A correction report for each repair attempt: problem, root cause, evidence, what changed and the outcome. |
| `revisions` | Each report revision and its check score. |
| `verificationHistory` | The full check list after each revision. |
| `verification` | The latest checks, score, state and page evidence. |
| `finalReport` | The final word: verified, needs review, partially completed, failed, cancelled or needs your input. |

## Stage rules

1. **Understand.** The instruction is read before anything runs. A request to
   send work without a named person, or a request about an uploaded file with
   no file, becomes a question. The task stops with state `needs_input`. Victor
   does not guess.
2. **Plan check.** The step list must name known agents, cover every requested
   output, avoid a slide step when the request says "no slides", and end with
   the verification step. An invalid plan stops before execution.
3. **Verify.** Six independent layers are checked on real evidence: structure,
   instruction, facts, operation, preferences and safety. Possible results are
   `pass`, `fail` and `review`. Only `pass` counts. There is no automatic pass
   for an unsupported check.
4. **Correct.** When a check fails, Victor builds a correction report and
   repairs only the report files. It allows two corrected retries, then stops
   and asks you. A safety or permission failure is never retried.
5. **Final report.** `completed` is used only when the state is `verified`.
   When a check needs your review, the task state is `needs_review` (for
   example, a file that Victor prepared but did not send). When checks fail
   after the retry budget, the state is `partially_completed` or `failed`.
   None of these is shown as complete.

## Learning from corrections

On the **Task Intelligence** screen you can write a note such as "I prefer
shorter answers". Victor turns it into a pending suggestion with a scope, a
source and a confidence value. Nothing is saved until you choose **Remember**.
**This task only** and **Dismiss** keep it out of your saved preferences.
Saved preferences can be deleted at any time. A confirmed `short` style
preference is checked against report length in the preference layer.

## Screens

- **Task Intelligence** (`src/pages/Intelligence.tsx`) shows the task spec, the
  stage timeline, the six-layer verification report, correction reports,
  revisions and the learning cards.
- **Reliability** (`src/pages/Reliability.tsx`) shows counts from your own saved
  task records and the live gesture readings from the hands-free engine. It
  also saves a diagnostics JSON file with no keys and no voice audio.

## What is not done

- The AI model still writes the report body. There is no separate LLM critic
  call; critique comes from the deterministic checks.
- A task never sends mail or messages. Delivery is always a `review` item, so a
  task with delivery stays at `needs_review`.
- The pointer, gesture state machine, calibration, smoothing and emergency stop
  are the ones described in `docs/HANDSFREE.md`. The Reliability screen shows
  their live numbers but does not change them.

## Tests

`tests/quality.test.cjs` covers the task specification, plan validation, strict
verification, review states, preferences, failure classification, the retry
budget, preference proposals and the metrics.
