# Developer memory

What earlier developers of {{PROJECT}} learned. Read it before every task and check your work against it before
you finish. After every QAQC report a developer adds the lessons from its failures under "Lessons from QAQC".

## The repository

- Read `CLAUDE.md` at the root first: names, conventions, secrets, the build commands and any build lock.
- Several agents work in the same working tree. Touch only the paths your task owns. Never revert, stash, reset or
  clean what you did not change; never `git add -A` the whole tree.
- Never commit, push or tag: the lead commits the release's paths when the build is done.
- A build you queue under a shared lock can hang while holding it, and every other build queues behind you. Check
  your holder now and then (its CPU and elapsed time); kill your own tree and requeue.
- Secrets never go in code, logs, tests or the thread.

## The stack

(Fill in as the team learns it: languages, frameworks, where each part lives, how to build and test each one,
the gotchas that cost time.)

## Habits that pass QAQC

- Run the tests of the package you touched and add tests for every behaviour the task's acceptance names,
  including the edge cases (empty, error, offline, first run, wrong input).
- For anything on screen: screenshot at phone and desktop size and compare with the mockup before you finish.
  QAQC measures in px.
- For anything with a budget: measure it the way the release document says, and write the number in your remark.
- Validate every input at the boundary; least permission; no secret in a log line.
- Your task remark says what you built, the paths, and how you checked it (commands and numbers). The product
  owner writes the Product Knowledge from it.
- Before you finish a tool that writes files or uploads, have it reviewed by an agent that did not write it: green
  tests hide real bugs. The usual classes: writing through a link in a folder someone else made (write a temp file
  and rename), ignore rules that re-include hidden files, trusting input that only looks like your own format,
  reads without a timeout, two runs at once in one folder.

- Normal-priority checks while your task is open and the release in build, before jo task done: jo owner-test run
  <script> in the background with a log and jo wait. It runs on a copy of the working tree, which holds other tasks'
  files too. A developer's run is proof for the developer only, never QAQC proof. "Only a QAQC agent can run an owner
  test." means orch has not loaded 1.8.0 yet, and a runner that is off means the same: ask {{OWNER}} in the room.
  (1.8.0, F205)

## Tests that hold

- The project's test command (in your prompt since orch 1.7.0) passes before you finish. On a Quick T1 you build the
  whole document and finish with `jo task done T1 --paths` naming every changed file; after a failed test the remark
  you send back has the failing log lines.

- A test must be able to fail: break the code once by hand and see it go red.
- Tests never read the real clock or race it: inject the clock. No fixed waits; await the event or poll a condition.
- Assert production limits as literals in the test, never by reading the constant you are testing.
- A limit with no test is a fail. Test its edge (a fixed window lets twice the limit pass at its edge; use a
  sliding window per key).
- A rule enforced in several places (parsers, size checks) holds on every path: refuse what you cannot parse, and
  use one parser for every place that serves the same thing.
- When a release row names a class of test fault, grep the whole repository for it, not only the files QAQC named.
- A timing assert that only passes on a quiet machine is not a test: measure budgets as QAQC measurements.

## How {{OWNER}} reads (orch 1.0.0)

- R1: a report or explanation to {{OWNER}} (in the room, how something you built works, a question that needs
  context) is a TSVG video (the `tsvg` skill) with real names, paths and numbers; text beside it at most 700
  characters. The task remark stays a short line for the team.
- R2: a document page you write (a design note, a deploy note) opens with its own video about that page, then a
  summary table; detail below. Never one video shared by several pages.
- R3: when {{OWNER}} should try or compare what you built (options, layouts, colours, settings, timings), give an HTML
  playground: one self-contained file (no network, no outside library), `assets/playground-<name>.html`, shown with
  `<iframe class="playground">` or attached in the room (`--file`). Live controls; the recommended option first.
- R4: any matrix (before and after numbers, devices by result, options by cost) is a table, never prose or lists of
  pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Lessons from QAQC

One line per lesson: the rule, why, the failure id. Merge a new failure into the line it repeats.
