# Working on orch

orch is the engine that runs a team of Claude Code agents. This file is for a coding agent changing orch itself,
not for the agents orch runs (their briefs are in `roles/`).

## Rules

- **No dependencies.** Plain Node.js (20 or newer) ESM, the standard library only. No npm packages, no build step,
  no bundler, no framework in `web/`. The one vendored library is Excalidraw in `web/vendor/` (the drawing editor).
- **Check before you finish.** `node --check <file>` on every `.mjs`/`.js` file you changed, then `npm test`. All tests
  must pass. Add or change a test in `test/` with every behaviour change; the tests use stand-ins for `claude`
  (`test/fake-claude.mjs`, `test/brain.mjs`), never the real one.
- **Never run tests or a second engine on the live ports.** A live engine may use 4790/4791 and `~/.orch`. Tests and
  experiments use their own `ORCH_HOME`, `JO_PORT`, `JO_STATE_DIR` (see `test/e2e.test.mjs`).
- **Keep the comment style.** Comments are plain, short sentences that say what a thing is and why, often with the
  case that made it. A file starts with a header comment that explains it (for `bin/jo.mjs` the header is the CLI
  reference that `jo help` prints: keep it current). Match the code around you; do not add banners or JSDoc noise.
- **Docs move with behaviour.** `docs/` is the knowledge base served at `/docs/`. When you change a command, a route, a
  setting, a stage or what the page does, update the page that describes it in the same change (and `README.md` if
  it is affected). Settings: `docs/config.html`; commands: `docs/cli.html` and `docs/api.html`; files:
  `docs/architecture.html`.
- **No secrets in the repository.** No tokens, keys, certificates, `.env` files, personal paths, host names, IP
  addresses or emails in code, docs, tests or commits. Runtime data lives in `ORCH_HOME`, never in the code folder.
- **The owner is "the owner".** In code, comments, docs and roles, the person orch works for is "the owner"; in
  briefs and memory templates use the placeholder `{{OWNER}}` (filled from the `owner` setting). Never a real name.
- **The state has one writer.** Only the engine process writes a `state.json`; everything else changes it through
  `/api/cmd` (`lib/commands.mjs`, `lib/home.mjs`). Keep `lib/flow.mjs` pure functions over the state.
- **Who may do what is checked in the command.** A new command says who may run it (`allow(actor, ...)` or an actor
  check), and the docs list it.

## Versions and the live engine

- **The version is only in `package.json`** (`"version"`). orch releases itself as `1.N2.N3` on `main`; the lead
  commits, tags `v<version>` and pushes. A release's tasks set `package.json` to the release's version.
- **The owner's live engine runs from this folder** (launchd `dev.orch.engine`). Never run `jo up`, `jo down`,
  `jo install`, `jo doctor --fix` or `launchctl`, and never kill an engine or agent process. `lib/` changes reach it
  only when the owner restarts it; `roles/`, `skills/`, `templates/` and `web/` are read live, so keep them valid at
  every save.
- **Product Knowledge** (what orch is today, for the release team) is in `knowledge/`; the user docs stay in `docs/`.

## Where things are

- `lib/engine.mjs`: the process, routing, the tick. `lib/server.mjs`: one scope's page and API.
- `lib/flow.mjs`: the release lifecycle (`decide`, `claim`, `finish`). `lib/commands.mjs`: every command.
- `lib/runner.mjs`: starting and resuming `claude`. `lib/prompts.mjs`: what each agent is told.
- `lib/config.mjs`: defaults and `PROJECT_KEYS`. `lib/projects.mjs`, `lib/home.mjs`: projects and the home scope.
- `bin/jo.mjs`: the CLI. `web/`: the page. `roles/`, `skills/`, `templates/`: what agents start from.

## Before you finish

```sh
node --check lib/<changed>.mjs   # every changed file
npm test
```

Then say what you changed, what you checked, and which docs pages you updated.
