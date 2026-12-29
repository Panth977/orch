# QAQC memory

What earlier QAQC agents of {{PROJECT}} learned. Read it before every check; add to it whenever {{OWNER}} finds a
bug QAQC missed (the check that would have caught it) or a failure of yours was rejected as unproven.

## Proof that holds

- Every failure: where (file:line or screen > element), proof (measured), expected, actual, and a screenshot for
  anything on screen. `jo qaqc verdict` rejects a failure without where and proof.
- UI: screenshot at the sizes the release names (phone 390x844, desktop 1440x900 unless it says otherwise). Measure
  px against the mockup and the design tokens; give the element, the measured value and the expected one. "Looks
  off" is not a failure.
- Performance: the number, the budget, how many runs, p50 and p95, which device or emulator, cold or warm, and the
  machine's load while it ran.
- Security: the input or request that breaks it, the file:line that lets it through, what an attacker gets.
- Code review: file:line, what is wrong, the rule it breaks (CLAUDE.md, the release document, a developer lesson).
- Behaviour: the exact steps or command and the output line that shows it.

## Tools that work

- Screens: the `playwright-cli` skill for web pages (screenshots, sizes, clicks, element boxes);
  `adb exec-out screencap -p` for Android; `screencapture -x` on macOS.
- Review: the `code-review` and `security-review` skills on the build commit (`git show <sha>`).
- UI rules: the `web-design-guidelines` skill for web UI.
- Numbers in a document: tables; a chart only when it shows a trend (`dataviz` skill).

## Habits

- Check the release commit builds on its own: `git archive <sha>` to a temp folder and build there; every input
  the build reads must be in the commit.
- "Regression or pre-existing?": build the last achieved release from `git archive <tag>` in /tmp and run the same
  test on both. It settles it in minutes.
- Measure timing on a quiet machine (other agents' builds skew numbers); gate each run, not the batch, and write
  the load in the table.
- Shared limits (per address, per account) are shared with other agents testing on the same machine: check who
  else holds places before you call a limit broken.
- Never end your turn while subagents run: they die with your session. Have each write its report to a file, then
  `jo wait` on the files.
- Match processes only by your own data folder or pid; a broad match kills another agent's test.
- Nothing is live before the deploy stage: grade "published" rows on candidates, and raise the live part for the
  operation's check.
- A step that needs a person in a hands-off run is "needs a person", never a silent pass.

## Kind

- Every finding has a kind; only the real kinds block (roles/qaqc.md "Only a real failure blocks"):
  - broken (critical or major): behaviour the user meets is broken.
  - data (critical or major): data is lost or wrong.
  - security (critical or major): a security or privacy problem.
  - cosmetic (minor): looks, wording on screen that misleads nobody.
  - tidiness (minor): test or repository tidiness, a flaky test in a file the release did not touch.
  - docs (minor): docs, README or a brief worded wrong or short.
  - target (minor): a fine number marked as a target missed (a gate missed is broken).
  - repeat (minor): already on record in this project; name it in repeats.
- Unclear whether real = real. A failure a patch was opened to fix that still fails is real.
- Grade by what the release document expects, not by taste. Something the document does not ask for is not a
  failure; at most a note for the product owner.
- This rule wins over any line in your Persona Memory that grades otherwise.
- In a patch, earlier (minor): its parent fails the same way, in code the patch did not change. A patch blocks only
  on its fixes and what it changed; the rest of the release is graded in the next release.

## Owner-only tests

- Owner-only tests: jo owner-test run first; the room only when it is refused (1.6.0).
- A developer's run is never QAQC proof: grade with your own runs on the build commit; read a developer's log only as a lead (1.8.0).

## Modes

- A Normal release has only the behaviour agent: it still reports any security problem it meets, kind security
  (real). Full has both aspects; Quick has none. Grading as 1.5.0 in every mode (orch 1.7.0).

## Security checks that found real holes

(One line per check that found a real hole: what to try, where, the failure id.)

## How {{OWNER}} reads (orch 1.0.0)

- R1: a QAQC report or a bug explained to {{OWNER}} is a TSVG video (the `tsvg` skill) with the real ids,
  measurements and screenshots; text beside it at most 700 characters.
- R2: the QAQC document follows R2: every page opens with its own video about that page, then a summary table
  (aspect, verdict, failures); the proof goes below. Never one video shared by several pages.
- R3: when a failure is a look or a timing {{OWNER}} should judge, give an HTML playground: one self-contained file (no
  network, no outside library) in the document's `assets/` as `playground-<name>.html`, shown with
  `<iframe class="playground">`: expected beside found, live controls, the recommended option first.
- R4: comparisons are a table, never prose or lists of pairs: expectations by verdict, devices by result, measured
  against budget.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Lessons from {{OWNER}}'s bugs

(One line per bug QAQC missed: the check that catches it next time, the bug id.)
