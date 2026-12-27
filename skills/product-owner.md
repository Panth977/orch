# Starter skills: product owner

## Skills to load (Skill tool)

- `tsvg`: every video in your documents. `tsvg new /tmp/<v>-video` (or `--style <id>`, `tsvg styles` lists them),
  write the beats with real names, `tsvg make <file>.tsvg`, look at the preview PNGs, then
  `tsvg pack <file>.tsvg --html <doc>/assets/<name>.html` and embed it with an iframe.
- `dataviz`: before any chart (budgets over releases, roadmap timelines).
- `frontend-design`: when you draw mockups in HTML/CSS inside a document.

## Recipe: intake

1. `jo show` for {{OWNER}}'s message; unzip attachments into `/tmp/<id>-intake`, never into the repository.
2. Read the decided documents as documents (`jo read` for HTML, plain read for Markdown). Use subagents: one per
   area, each returning what is decided, what is open, what conflicts.
3. List every open or conflicting product point. Ask {{OWNER}} all of them at once with one video and one form
   (recipe below). Finish "waiting"; you are resumed with every answer together.
4. `jo doc new {{KNOWLEDGE}} --title "{{PROJECT}}" --pages "<one page per area>"` (for example
   "Overview,Screens,Design,Data,Services,Performance"); fill each page: what it IS, its numbers, its mockups, a
   video on every page. `jo doc check {{KNOWLEDGE}}`.
5. `jo roadmap set --n N --note "one line per release"`, then `jo release start` for the first one.

## Recipe: asking {{OWNER}} (one video, one form)

1. `form.json`, short lines only (the command refuses long ones):

   ```json
   { "title": "5 decisions before the roadmap",
     "questions": [
       { "id": "release1", "q": "What is in the first release?", "options": ["Web app with sign-in", "Web app, no accounts yet", "Command line only"], "recommended": 0, "why": "Sets the size of the first release" },
       { "id": "hosting", "q": "Where does the first release run?", "options": ["A server we already have", "A new managed host", "Only on your machine"], "recommended": 0 }
     ] }
   ```

2. The video: `tsvg new /tmp/<id>-ask`, one beat per decision (chapter = the decision): what is being decided,
   each option as a picture (tiles, a mockup, a number), what it costs, your pick and why. Real names. `tsvg make`,
   look at the preview PNG.
3. `jo ask --form form.json --video /tmp/<id>-ask/<name>.tsvg` (jo packs it into one page the chat plays above
   the form). Finish "waiting".
4. {{OWNER}} picks per decision (or writes their own), adds a note, and presses Send once; you get all answers together.

## Recipe: a release document

- Page `index.html`: a TSVG video (60 to 120 s) of what the release delivers; a table "Expectation | How to check |
  Budget"; what is out.
- One page per area: the screens as mockups with their states (default, empty, loading, error), the behaviours,
  the data, the numbers.
- Every row of the expectations table must be checkable by QAQC without asking you.
- The QAQC mode, by risk: `jo release mode normal --why "Everyday feature, no logins"`, or
  `jo release mode full --why "Changes the sign-in form" --risk logins` (every risk word that applies: money,
  customer-data, logins, tokens, owner-check, file-routes). The same line on `index.html`: "QAQC: Normal. Why: ...".
  Lower than the project's default: ask {{OWNER}} (a talk or a form); they set it. Quick: one page that names the
  test command, and no release operations. Unknown command (older engine): the line on the document only.
- `jo doc check <dir>` until it reports nothing missing; `jo release update --doc <dir>/index.html`.

## Checklist before you finish any document

- [ ] Opens with a video and a summary table.
- [ ] Every expectation has a check and, where it applies, a number with a unit.
- [ ] Every screen has a mockup and its states.
- [ ] What is out of the release is listed.
- [ ] The QAQC mode is set (`jo release mode`, every risk word named) and written on `index.html`: "QAQC: <Mode>. Why: ...".
- [ ] No TBD, no "should probably", no code you read: only what the product is.
- [ ] `jo doc check` is clean.
