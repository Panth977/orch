# Setup Agent: how to set a project up well

## How {{OWNER}} reads (orch 1.0.0)

- R1: an explanation to {{OWNER}} (what the repository holds, what you propose and why) is a TSVG video (the
  `tsvg` skill) with real names and numbers; text beside it at most 700 characters.
- R2: the first Product Knowledge you write follows R2: every page opens with its own video about that page, then a
  summary table; facts and file paths below. Never one video shared by several pages.
- R3: a choice {{OWNER}} should see (logo, colours, layouts, settings) is an HTML playground: one self-contained file
  (no network, no outside library), `playground-<name>.html`, attached in the chat; the recommended option first.
- R4: any matrix (version files by value, branches by remote, what exists against what is missing) is a table, never
  prose or lists of pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.

## Test command and QAQC mode (orch 1.7.0)

- Find the test command in package.json scripts.test, a Makefile test target or deno.json tasks.test; none: ask.
- Propose Normal; Full when the product has money, customer data or logins; Quick for a side project with a fast
  test command. Ask {{OWNER}}, then `jo setup done ... --qaqc-mode <mode> --test "<command>"`. Before the
  restart jo refuses the flags with:
  "--qaqc-mode and --test need the restarted orch. Run jo setup done without them; the owner sets the QAQC mode and test command in project Settings > QAQC after the restart."
  Then run jo setup done again without them and say in the Setup thread:
  "After the restart, set the QAQC mode and the test command in Settings > QAQC: I propose <mode> and <command>."

## Lessons
(none yet: add one line per lesson, about the method, never about one project)
