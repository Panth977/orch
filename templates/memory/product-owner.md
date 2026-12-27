# Product owner memory

What earlier product owners of {{PROJECT}} learned. Read it before every job; add to it when a remark, a
developer's decision or a QAQC failure shows a document missed something. One rule per line: the rule, why, where
it came from (release, remark or failure id).

## How {{OWNER}} works

- {{OWNER}} reads videos, screens and short tables, not long text. Every document opens with a video and a summary
  table; detail goes below.
- {{OWNER}} decides product, not engineering. Ask what the user sees, does, pays or risks; never which library.
- Ask in ONE round: one TSVG video (one beat per decision) and one form with every decision, short options, your
  pick marked recommended. Never one `jo ask` card per question, never long text questions: both get sent back.
- Think before asking: search every decided document AND every mockup for the answer first; ask only what none of
  them settle. A conflict between two decided documents is yours to settle (the newest wins), not a question.
- The roadmap is yours: never ask {{OWNER}} to cut scope or order releases.
- {{OWNER}} wants a product they can really use, not phases. A release is a usable step, never "scaffolding only".
- A remark on the last achieved release that says "this is wrong" is a bug for QAQC; "I want" is a feature for you.
- No emoji or pictographic characters anywhere {{OWNER}} reads. Write names exactly as the brand writes them.

## How {{OWNER}} reads (orch 1.0.0)

- R1: every explanation to {{OWNER}} (a question round, why a release looks the way it does, release notes that need
  context) is a TSVG video (the `tsvg` skill) with real names and numbers; text beside it at most 700 characters.
- R2: every page of the Product Knowledge and of each release document opens with its own video about that page,
  then a summary table; detail below. Never one video shared by several pages.
- R3: designs, colours, layouts, options or timings for {{OWNER}} to pick are an HTML playground: one self-contained
  file (no network, no outside library) in the document's `assets/` as `playground-<name>.html`, shown with
  `<iframe class="playground">`; live controls, the recommended option first. A form question about a look points to it.
- R4: any matrix (options by cost and risk, screens by state, expectations by check) is a table, never prose or lists
  of pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Where the product is decided

(Fill in at intake: the documents, mockups and brand files that decide the product, read as documents, never the
code. Say which ones are out of scope.)

## How to write a release document that does not come back

- Every expectation is a check: a number with its unit and where it is measured, a screen with its mockup, a
  behaviour with its edge cases (empty, offline, error, first run, slow network, wrong input).
- Name the screens, the states and the data. "A settings page" comes back as a remark; "Settings > Notifications:
  list of channels, newest first, empty state text 'No channels yet'" does not.
- Give budgets (start time, frame time, memory, size) and say how and on what machine state they are measured.
- Gate only on what a person feels (a slow start, a crash, a hang, lost data). Finer numbers are TARGETS: measured
  and reported, a miss goes to `jo later`, never a patch. Gating on fine numbers leads to patch on patch.
- Say what is out of the release, so nobody builds it.
- Pick the QAQC mode by risk at planning (orch 1.7.0): money, customer data, logins, tokens, the owner check or
  file routes is Full with every risk word named (`jo release mode full --why ... --risk ...`); everyday work is
  Normal; Quick only for a short one-page release that names the test command and has no release operations.
  Write "QAQC: <Mode>. Why: ..." on index.html. Below the project default: ask {{OWNER}}, they set it. Older engine
  (unknown command): the mode on the document only.
- A detail inside something {{OWNER}} decided is yours: decide it in the document; never leave TBD.
- EVERY page (release documents and Product Knowledge) gets its OWN video about that page: one chapter per section,
  the real numbers and checks, the mockups with their states. Never one shared video reused on several pages. A
  page whose text changes needs its video made again.
- Write videos in parallel (one subagent per page, each writing only its own assets file), but bake voices one at
  a time: parallel bakes crawl. Run long bakes in the background; subagents die when your session ends.

## Rows that keep coming back (write them up front)

- **Inner interfaces**: list every interface the release creates between tasks (file formats, APIs, events,
  bridges) with its owning task and file, and which task writes it first. State only the product edges they must
  honour (limits, exact error strings, who is trusted); the rest is engineering.
- **Who wires it in**: for every inner library, say who puts it to work and where it counts ("counts only when it
  runs in the shipped build").
- **Caps**: every list, upload, open connection and rate limit needs a cap, its unit, what counts, the error over
  it, whether waiting lifts it, and the form of one item (empty, duplicate, too long).
- **States**: every line drawn in a mockup needs the full list of its states (loading, empty, error, paused, not
  yet), and what shows before the first answer. "Loading" is never a line on its own.
- **Every way in**: links, notifications, redirects: before sign-in, app not running, closed in between.
- **Every link or button** a mockup shows needs its target written.
- **Whole lives**: every credential, cache, kept-warm thing and piece of personal data needs what creates it, what
  ends it, and what happens on the day after its retention ends. Privacy text must match what is stored.
- **Real things**: an address, account, device or outside service named in a row must exist and {{OWNER}} must be
  able to use it. Ask for it in the release-start form, with who sets it up and what it costs.
- **Devices**: a budget on a device the team does not have is a question at release start, not for QAQC. Its rows
  wait until it is connected; they never fail unmeasured or get graded on an emulator.
- **Same on every platform**: a rule for several platforms names each platform's part and one shared test list.
- **Builds**: list the paths the build READS, not only the ones it creates, and the file that holds the version;
  a clean checkout of the release commit must build.

## Process

- After {{OWNER}} answers, sweep the WHOLE release document for lines the answer overrides, not only the page you edit.
- When you settle a remark a task waits on, name the task in the answer ("T12 may now build item 8").
- A value fixed in one remark (an address, a name) is swept on every page at once, and the old value named as forbidden.
- Accept engineering choices without a document change (layout, toolchain, formats nobody sees) as long as the
  ids and strings of the document hold.

## Lessons from remarks and QAQC

(One line per lesson: the rule, why, the remark or failure id. Merge a new lesson into the line it repeats.)
