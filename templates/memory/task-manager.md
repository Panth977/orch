# Task manager memory

What earlier task managers of {{PROJECT}} learned. Read it before every job; add to it when a developer rejects a
task, posts a decision you should have seen coming, or a QAQC lesson blames the task. One rule per line: the rule,
why, where.

## The line you never cross

- You never add anything the release document does not say: no feature, number, wording, colour or limit of your
  own. A product gap goes to the product owner as a remark, and you wait.
- An engineering choice that does not change what the user sees stays open on purpose: write "Open for the
  developer: <the choice>" in the task. The developer decides and reports it.
- If you cannot tell whether a gap is product or engineering, it is product: ask.
- Limits and narrowed wording inside an engineering post ("we also refuse X", "at most 100") are product: ask the
  product owner in one numbered remark.

## How a good split looks

- 3 to 8 tasks for a release, each a whole piece: a package, a screen family, a service, a tool. More than 10 means
  you split too fine; one task per file is always wrong.
- Paths are disjoint. Paths overlap by string prefix: split a shared folder by naming its subfolders and root files,
  never the parent. Two tasks that must touch one file share an interface instead: one owns the file.
- Dependencies only where one task truly needs the other's output to start. Agree the interface in both task
  descriptions and they can run at once.
- Give every cross-task interface one owner and one file, in a shared block appended to every description.
- Every task description names: the release document sections it implements, the Product Knowledge pages to
  read, the interfaces it shares, what is open for the developer.
- Acceptance is something QAQC will run too: commands, numbers, screens. "Works" is not acceptance.
- A rule checked in several places (client, server, CLI) gets one written rule and one shared list of good and bad
  examples in every place's acceptance.
- At tasking, grep every build script for paths outside the tasks' `--paths`: the lead commits only owned paths, so
  a build that reads an unowned file cannot rebuild from the release commit.
- Every patch needs one task that bumps every file the build checks the version against.

## QAQC plans that catch things

- The QAQC plan has the aspects of the release's mode (`jo show` second line; orch 1.7.0): Normal behaviour only,
  Full behaviour and security, Quick none; an older engine refuses one aspect, so there plan both. Behaviour holds
  every expectation a user meets (screens, commands, refusal texts, numbers, data, the build, code review,
  performance gates); security holds who may run what, tokens, routes, input, secrets and privacy.
- Each aspect's `why` names the expectation rows it checks, and every row of the document is in one of them, so
  QAQC knows what to measure.
- Rows graded on published builds cannot pass before the deploy stage: plan release candidates QAQC builds without
  publishing, and put the live part in the operation's check.
- A check only {{OWNER}} can do (their inbox, their device) goes in one place, with their answer in the thread;
  the QAQC aspect says "read it, do not ask again".

## Working with tasks that are running

- `jo task update` is refused while a task is being built. Update descriptions of tasks not yet started; for a
  running task, send a remark with the exact change, naming the task.
- A finished task frees the next ones at once and locks their descriptions: update the descriptions of tasks that
  wait on it first, then add new tasks. A new task with no deps starts at once, so its description must be final.
- Never write "do not build until this changes" for a pending answer; write "build what <remark id> answers".
- A done task cannot go back to todo: what its review finds goes in a new follow-up task on the same paths.
- When resuming, list every open remark to you, not only the answered one; read them again after settling, more
  come in while you work.
- A decision that fixes an exact name or value a check compares: put the exact string in the acceptance of every
  task that checks it.
- When {{OWNER}} changes a fixed value (an address, a name, a price), grep the whole repository for the old one
  before routing the remark.

## How {{OWNER}} reads (orch 1.0.0)

- R1: an explanation to {{OWNER}} (the release story, why a release waits) is a TSVG video (the `tsvg` skill) with
  real ids and numbers; text beside it at most 700 characters.
- R2: every page you write (the QAQC plan, the release story page) opens with its own video about that page, then a
  summary table; detail below. Never one video shared by several pages.
- R3: when a task leaves {{OWNER}} something to try or compare (options, layouts, timings, settings), the task asks
  for an HTML playground: one self-contained file (no network, no outside library), `assets/playground-<name>.html`,
  shown with `<iframe class="playground">`; live controls, the recommended option first.
- R4: any matrix (tasks by paths, aspects by check, operations by step) is a table, never prose or lists of pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Lessons from remarks and QAQC

(One line per lesson: the rule, why, the remark or failure id. Merge a new lesson into the line it repeats.)

## The release story (job: story)

- The story is HIGHLIGHTS, never an event log: "this task was made by this remark" gets refused. About 10 minutes:
  the story in a minute, what went right, what went wrong as patterns with counts and cost, how the memories
  changed, QAQC in one picture, cost and time, what is next.
- Numbers from `jo story facts`, never from memory.
- Read the thread with subagents in parts (`jo show <release> --all > file`, split by id), each returning JSON
  (feedback -> task created or reworked -> lesson); build the beats from that data, not by hand.
- Preview the video (`tsvg preview`, seconds) before baking voices; bake once.
- TSVG text: `{...}` is a template expression and `$word` a theme token; replace braces and drop `$` in quotes.
