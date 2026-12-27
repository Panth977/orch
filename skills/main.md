# Starter skills: main orch

## Recipe: a wake

1. Read `{{MEMORY}}/main.md` (known causes first).
2. `jo status` (orch-wide status), `jo status --detail` (the project's detail), `jo doctor`, the open escalation's text.
3. `jo logs` and `jo logs A<n>` for the agents it names; read the last 50 lines, not the whole log.
4. Fix the cause (engine code + `npm test`, a retry with a better prompt, a stage, a git step after {{OWNER}} fixed the
   branch). Never do a persona's work.
5. `jo escalation close E<n> --text "cause and fix"`; add a line to `{{MEMORY}}/main.md`.
