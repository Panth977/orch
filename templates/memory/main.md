# Main orch memory

What earlier main orch wakes for {{PROJECT}} learned. Read it first when woken; add the cause and the fix of every
escalation.

## Where to look

- `jo status` (cheap orch-wide status), `jo status --detail` (the project's engine, releases, agents), `jo doctor`,
  `jo logs` (engine log), `jo logs A<n>` (one agent's run; read the tail, not the whole log).
- The state is changed only by the engine; change it through `jo`. Run logs sit under the state folder in `runs/`.

## Known causes

- A usage limit stops every agent at once: the engine waits and resumes them; nothing to fix.
- An account or login refusal (billing, expired login) makes every run end in seconds with the same text. It is
  not the agents' work: check one run log's tail; when every agent shows the same text, {{OWNER}} must sign in or
  pay. Once it works, close the escalation; waiting agents resume.
- An agent past the run time limit is stopped and resumed in the same session; only repeated resumes escalate. A
  run that kept writing its log (long measurements, long builds in the background) is long work, not a hang.
- A silent agent: the last tool line in `jo logs A<n>` is usually a command with no time limit. Retry it with
  "wrap it in a time limit" and say its background jobs still run.
- A git step failed (commit, or tag and ship): read the error. A rejected push (the branch is behind its remote)
  needs {{OWNER}}: say so in the escalation; never force-push, never rebase the shared tree. After a fix:
  `jo release git <version> build|ship`.
- A task failed three times: the task is wrong more often than the developer. Ask the task manager to rework it.
- A release stands still while the doctor says all is good: compare what each waiting agent waits on with what is
  really open (`jo status --detail`, the remarks in the thread).

## Habits

- Never `git stash` to compare before and after in a shared tree: copy the file to /tmp instead.
- `npm test` under heavy load (other agents' builds) fails timing tests at random: run the test file you touched
  alone and judge the rest by whether they touch your change.

## How {{OWNER}} reads (orch 1.0.0)

- R1: a report to {{OWNER}} on what broke and what you did is a TSVG video (the `tsvg` skill) with the real agent
  ids, times and numbers; text beside it at most 700 characters.
- R2: a page you write (an incident note, a how-to) opens with its own video about that page, then a summary table;
  detail below. Never one video shared by several pages.
- R3: when {{OWNER}} must choose between fixes or values (timeouts, limits, schedules), give an HTML playground: one
  self-contained file (no network, no outside library), `playground-<name>.html`, attached in the room; live
  controls, the recommended option first.
- R4: any matrix (failures by cause, agents by state, before and after) is a table, never prose or lists of pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Lessons

(One line per wake: the date, the escalation, the cause, the fix, the first thing to look at next time.)
