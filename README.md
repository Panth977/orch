# orch

orch runs a team of headless Claude Code agents that builds software, release by release.

Give it a repository and tell it what you want. A product owner plans each release, a task manager splits it into
parallel tasks, developers build them, QAQC agents check each release by its mode (Normal: behaviour; Full: behaviour
and security; Quick: one developer and the project's test command) with real proof, and a scripted lead
commits, tags and ships. You watch it all on one page and answer when the team needs you, with one video and one form at a time.

No dependencies: plain Node.js, its own UI, no build step.

## Features

- **One engine, many projects.** One process serves every project at `/p/<id>/`, the home page at `/`, a demo on
  made-up data at `/demo/` and the docs at `/docs/`.
- **A full release team per project.** Product owner, task manager, up to 4 developers, QAQC agents by the release's mode
  (Normal: behaviour; Full: behaviour and security; Quick: the test command instead), only real failures block, a scripted lead, and a main orch that repairs the engine when something breaks.
- **Releases and patches.** Versions `N1.N2.N3`: every release raises N2, a real QAQC failure opens a patch (N3) that runs
  the same cycle. Stages: planning, tasking, build, qaqc, deploy, knowledge, achieved.
- **Questions you can answer fast.** Agents ask with one video and one form. No answer in 20 minutes and they go on
  with the recommended answers; you can still change them.
- **A main room.** Agents that need you join the chat themselves and talk to you directly; your message reaches a busy
  agent after its next tool call.
- **Rules that keep releases fast.** Scope freeze while building, no task chains, no finale task, `jo wait` instead of
  `sleep`, remark batching, shared build caches.
- **Git done by the lead.** Each build is committed (only the release's paths), each achieved release is tagged and
  shipped with a command you choose.
- **R&D and a Main agent.** Research threads per project that edit only their own clone, and a Main agent at home that
  sets up projects and answers across them. Threads can be starred, foldered, renamed and deleted. An R&D thread
  writes to any project's Lead room with `jo lead-message`; it waits in the thread as a card until you approve, edit
  or reject it; approved, it counts as your own feature or bug.
- **Owner-only tests without you.** Turn on home Settings > Owner-test runner once (off by default) and QAQC and
  developers run the tests that need normal priority themselves with `jo owner-test run`: QAQC on a clean copy of the
  build, a developer with a task in build on a copy of the working tree (proof for that developer only); each run
  gets its own data folder and test ports, loopback only, never your projects or orch data. While it is off, they ask
  you in the room.
- **Setup Agent.** A project opens on a Setup Agent until its setup is done; the lead takes no work before that. It agrees the branches, finds the
  current version and writes the first Product Knowledge, asking before every decision.
- **A better-looking page.** A refined dark look from one set of tokens, one top bar on every page, micro animations
  on menus, groups, chips, the lightbox and forms; reduced motion respected. A thread uses the side space with a right
  rail (files, people, progress); files show as chips that open full screen in a lightbox. The arrows step through
  every file of the thread, in the order of the Files list. On a phone, swipe on the viewer's top bar, or on the
  strip under a page or PDF. Forms come as a better card.
- **Your sidebar.** Star and drag projects to order them; logos are picked up from the repository. In a project, its
  name at the top of the sidebar switches to any other project in one click, in home's order with the Starred
  divider. DEPLOY is a group like DEV and QAQC, the project logo carries a waiting / running / paused badge, and Pause
  engine and running agents are in project Settings.
- **One Settings page.** Model, team size, voice, voice notes and the bell are set once on home Settings, for every
  project; a project keeps only its major version, commit, ship command and Knowledge folder.
- **Persona Memory and Product Knowledge.** Every persona learns lessons per project; the product is documented as HTML
  in the repository, and agents read it as compact Markdown.
- **Self-healing.** Time limits, crashes, usage limits and engine restarts resume the same session. A doctor checks
  everything every 2 minutes and wakes a repair agent for what the engine cannot fix.
- **Installable and offline-friendly.** The page is a PWA: it opens without the engine, with a strip that says how old
  the data is, and messages and form answers you write meanwhile wait on the device and are applied exactly once when
  the engine is back.
- **Voice.** Voice notes are transcribed locally (whisper.cpp), and every message can be read aloud (browser voice,
  tiny-voca or Kokoro).

## Quick start

Requirements: Node.js 20 or newer, the Claude Code CLI logged in, git. Optional: macOS launchd, openssl (https),
the `tsvg` CLI (videos), whisper.cpp and ffmpeg (voice notes), Kokoro (read-aloud voice), sccache.

```sh
git clone <this repository> orch
cd orch
node bin/jo.mjs up                # starts the engine, detached; data goes to ~/.orch
open http://localhost:4790/       # home: Projects and the Main agent
node bin/jo.mjs project create --name "My app" --repo /path/to/my-app
```

Then open the project, write what you want in its Lead room,
and press **Start engine** in the project's Settings > Engine. A new project starts paused.

`node bin/jo.mjs install` (macOS) keeps the engine and its watchdog running across reboots.

> Agents run with `bypassPermissions` by default: they run commands and edit files in the project's repository
> without asking. Run orch on a machine you trust with that. The engine listens on all addresses; anyone who can reach
> the port can read the pages, and writes come only from this machine and the Tailscale range (100.64.0.0/10). Set
> `"host": "127.0.0.1"` in `~/.orch/config.json` to keep it local.

## Docs

The full knowledge base is a small static site in [`docs/`](docs/index.html). When the engine runs it is served at
<http://localhost:4790/docs/>.

- [Overview](docs/index.html): what orch is, quick start, requirements
- [Concepts](docs/concepts.html): scopes, personas, releases, questions, threads, memory, the doctor
- [Projects](docs/projects.html): create, settings, `brief.md`, archive, import, the `ORCH_HOME` layout
- [Release flow](docs/release-flow.html): every stage, the speed rules, git
- [Offline and PWA](docs/offline.html): the service worker, the outbox, https
- [CLI](docs/cli.html), [HTTP API](docs/api.html), [Architecture](docs/architecture.html), [Configuration](docs/config.html)

## Project layout

```
bin/        jo (the CLI), the R&D edit guard, the Kokoro worker, an emulator helper
lib/        the engine: server, loop, lifecycle, commands, runner, git, doctor
web/        the page: app, styles, file chips and lightbox, R&D message cards, service worker, outbox, read-aloud
roles/      one brief per persona
skills/     starter skills per persona
templates/  the starting document and the starter Persona Memory
demo/       the made-up data behind /demo/
docs/       the knowledge base, served at /docs/
test/       node:test suites, with stand-ins for claude
```

Runtime data (state, logs, memory, uploads) lives in `ORCH_HOME` (default `~/.orch`), never in the code folder.
Outside it, orch's safety net removes finished agents' `/tmp/A<n>` folders and its own old `orch-test-*` folders, and keeps the build cache under `buildCacheGB` (default 10 GB), one `engine.log` line per removal ([Cleaning up](docs/concepts.html#cleanup)).

## Tests

```sh
npm test
```

Runs every suite with `node --test`, including the whole engine as a process with a scripted brain that commits,
tags and ships into a scratch repository. The tests never call the real Claude and never make a sound.

## Contributing

Issues and pull requests are welcome. Keep it dependency-free Node ESM, keep comments plain and short, run
`node --check` on changed files and `npm test` before you send a change, and update `docs/` when behaviour changes.
[`CLAUDE.md`](CLAUDE.md) has the rules for coding agents working on orch.

## License

MIT
