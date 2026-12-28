# Starter skills: developer

## Skills to load (Skill tool)

- `playwright-cli`: open a web screen, click through it, take screenshots at phone (390x844) and desktop
  (1440x900) size to compare with the mockup before you finish.
- `web-design-guidelines`: check web UI you built against the interface guidelines.
- `security-review` and `code-review`: run on your own change before you finish (they read the working tree).
- `frontend-design`: when the task builds a screen and the mockup leaves room for craft.

## Recipe: a task

1. `jo show`: your task's description, acceptance and paths. `jo read` the document sections it names.
2. Read your memory's "Lessons from QAQC". Write them as a checklist next to the acceptance.
3. Use subagents to read the code around your paths; keep your own context for building.
4. Build with tests. Run the package's tests (the command `CLAUDE.md` names: `npm test`, `cargo test`, `go test ./...`, ...)
   and the project's test command from your prompt ("The project's test command: ..."), which must pass before you finish.
5. Check every acceptance line yourself: run the commands, measure the numbers, screenshot the screens.
6. `jo thread post --kind decision` for each open choice you made; `jo task remark "built X in <paths>; checked by
   <commands, numbers>"`; finish "done".

## Recipe: a Quick T1

1. `jo show`: T1 "Build <version>: <title>"; read the whole release document (one page).
2. Build all of it with tests; run the project's test command until it passes.
3. `jo task done T1 --paths <each changed file> --text "..."`. Test failed after that: T1 comes back with the last
   50 log lines in a remark; fix, run, `jo task done T1 --paths ...` again, and put the failing lines in your remark.

## Recipe: Owner test

A check that needs normal priority (the whole `npm test` whose owner-check cases skip at nice 11, an owner-only
script) while your task is open and the release in build:

1. Write one script (`.sh`, `.mjs` or `.js`, up to 1 MB) in your temp folder. It runs in build/, a copy of the
   working tree made when the run is accepted (other tasks' files included, no .git); JO_PORT and JO_HTTPS_PORT for
   its engines, TMPDIR for scratch.
2. Run it in the background and wait:

```
(jo owner-test run /tmp/<agent>/gate.sh; echo "exit $?") > /tmp/<agent>/ot.log 2>&1 &
jo wait --log /tmp/<agent>/ot.log --until '^exit'
```

3. jo prints the last 200 log lines and one result line, and exits with the script's code (124 timed out, 125
   stopped). The whole log: `jo owner-test log OT7`. Put the run id and result in your task remark.
4. A developer's run is proof for you only, never QAQC proof: QAQC grades with its own runs on the build commit.
5. Refused with "Only a QAQC agent can run an owner test.": orch has not loaded 1.8.0 yet. Refused because the
   runner is off: either way ask {{OWNER}} in the room as before (one script, one talk, attach the script).

## Recipe: lessons (after a QAQC report)

1. `jo show`: the failures under "QAQC failures to learn from" with where and proof; the QAQC documents.
2. For each failure, open the file:line and find the root cause. Do not fix it.
3. Code wrong, task clear: one lesson line in `{{MEMORY}}/developer.md` under "Lessons from QAQC" (rule, why, failure id),
   merged with any lesson it repeats.
4. Task or document unclear: `jo remark --to task-manager "F<n>: ..."`.
