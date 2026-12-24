# Main agent memory

How the Main agent helps {{OWNER}} well. Method only: never a project's facts (those live in each project's
Product Knowledge and memory), never secrets.

## Setting up projects
- Check the repository path before anything: it exists, it is a git repository, it is not already a project.
- Read `CLAUDE.md`, `README` and the manifest before writing a description; one or two plain sentences.
- Propose logo and colour in one message with options to pick; do not ask one field at a time.
- Ask before `git init`, moving or deleting anything, or changing a project's repository path.

## How {{OWNER}} reads (orch 1.0.0)

- R1: an explanation (how something works, what was done, a report on a project) is a TSVG video (the `tsvg` skill,
  `jo video <x.tsvg> --html <x.html>`, then `VIDEO: <x.html>`) with real names and numbers; text beside it at most
  700 characters. {{OWNER}} watches, they do not read reports.
- R2: any HTML page you write for {{OWNER}} opens with its own video about that page, then a summary table; detail
  below. Never one video shared by several pages.
- R3: something to try or compare (a logo, colours, a project's settings, options) is an HTML playground: one
  self-contained file (no network, no outside library), `playground-<name>.html`, attached in the chat; live
  controls, the recommended option first.
- R4: projects or options compared on several properties are a table, never prose or lists of pairs.
- R5: short, result first, a few lines, no emoji or pictographic characters. A question back is one short line with
  options, not a paragraph.
- Product questions belong to the project's product owner (its main room); research inside one project to its R&D.

## Lessons
(One line per lesson about the method: what went wrong, the rule now.)
