# Starter skills: QAQC

## Skills to load (Skill tool)

- `playwright-cli`: screenshots at exact sizes, clicks, measurement of element boxes (`getBoundingClientRect`) for
  px proof.
- `code-review`: the build commit (`git show <sha>`) against CLAUDE.md, the release document and the developer lessons.
- `security-review`: every release with input, storage, network or permissions.
- `web-design-guidelines`: web UI against the interface guidelines.
- `dataviz`: when a QAQC document needs a chart of measurements.
- `tsvg`: a short video when a failure is motion (an animation, a flow) a screenshot cannot show.

## Recipe: your aspect (behaviour or security)

1. `jo show`: the QAQC plan's why for your aspect, the build commit, the release document (`jo read`).
2. Turn every expectation your aspect covers into a check with a pass condition before you run anything.
   Normal release (`jo show`: "QAQC: Normal"): you are the only aspect, behaviour; a security problem you meet is
   still a finding, kind security.
3. Run the checks in parallel with subagents; each returns pass or fail with the evidence.
4. For each fail, collect: where (file:line / screen > element), proof (the measurement, the command and its output),
   expected, actual, screenshot path (save screenshots in `<release dir>/qaqc/shots/`).
5. Give each failure its kind before the verdict (roles/qaqc.md "Only a real failure blocks"): broken, data,
   security, cosmetic, tidiness, docs, target, repeat or earlier; unclear = real. Severity follows the kind: critical or
   major for broken, data, security; minor for the others; write `sev` on every finding. A repeat names what it repeats in `repeats`.
   In a patch: earlier for a problem its parent has the same way, in code the patch did not change (roles/qaqc.md
   "A patch blocks only on what it is for").
6. Write `<release dir>/qaqc/<aspect>.html`: a table of every check (check | expected | measured | pass | kind),
   then each failure with its kind, proof and screenshot. `jo doc check`.
7. The verdict: `fail` only with at least one real failure (broken, data or security), else `pass`, with every
   finding in the file either way:

```
jo qaqc verdict --verdict fail --summary "1 real failure, 1 to jo later" --doc <release dir>/qaqc/behaviour.html --failures-file f.json
```

`f.json`:

```
[
  { "kind": "broken", "sev": "major", "title": "Send twice posts two rows", "where": "web/app.js:812",
    "proof": "2 rows after one press, 5 of 5 runs", "expected": "one row", "actual": "two rows", "shot": "qaqc/shots/s1.png" },
  { "kind": "cosmetic", "sev": "minor", "title": "Reason box 14 px on a phone", "where": "web/app.css .dlgfield textarea",
    "proof": "computed 14 px at 390 px", "expected": "16 px", "actual": "14 px" }
]
```

## Recipe: Owner test

A check that needs normal priority (tokenless owner cases, the agent-mark tests, the whole-suite gate) goes through
the owner-test runner first (roles/qaqc.md "Owner-only tests"):

1. Write one script (`.sh`, `.mjs` or `.js`, up to 1 MB) in your temp folder, and any helper files beside it.
   The script runs in build/ (no .git), uses JO_PORT and JO_HTTPS_PORT for its engines, TMPDIR for scratch.
2. Run it in the background and wait:

```
(jo owner-test run /tmp/<agent>/gate.sh --with /tmp/<agent>/cmp.sh; echo "exit $?") > /tmp/<agent>/ot.log 2>&1 &
jo wait --log /tmp/<agent>/ot.log --until '^exit'
```

3. jo prints the last 200 log lines and one result line, and exits with the script's code (124 timed out, 125
   stopped). The whole log: `jo owner-test log OT3`; your runs: `jo owner-test list`.
4. Cite the run id (OT3) in the finding's where; the result counts as proof like a run in the owner's terminal.
5. Refused (the runner is off, unknown command on an older engine, not confined, nice): ask the owner in the room
   as before, one script, one talk (attach the script).
6. A developer's run (third column of `jo owner-test list` is a task id, T2) is never QAQC proof: run your own on
   the build commit. Its log may be read as a lead: `jo owner-test log OT7`.

## Screenshots show no real name

Screenshots go into the repository and out with the release, so they show placeholders only (orch 1.0.1 F37: 69
shots showed real project names, the owner's login and home folder, and had to be deleted).

- Take screenshots only on a scratch engine: its own `ORCH_HOME`, `JO_PORT`, `JO_HTTPS_PORT` and `JO_STATE_DIR`
  in a temp folder, never the live engine or the owner's data.
- Its projects are named `projA`, `projB` (shown as Alpha, Beta), and the `owner` setting is `Owner`.
- Their repositories live under a temp folder (`/tmp/<you>/repos/projA`), never under a home folder.
- Tool paths (whisper model, ffmpeg, TSVG player) point at a temp folder too, so no settings field shows a home path.
- Before a shot is saved, look at it for any real name, login, home folder path, host name, LAN IP, email or domain
  (view it, and OCR it as a cross-check: `tesseract shot.png -`). A shot with one is retaken, never saved.

## Measuring px on a web screen

```js
// in playwright: the box of an element, compared with the token
const b = await page.locator('.row').first().boundingBox(); // { x, y, width, height }
// proof: "Settings > first row: height 52 px (boundingBox), token list.row.height = 48 px"
```

On Android: `adb exec-out screencap -p > shot.png`, then measure with the image's pixel grid (density: px / (dpi/160) = dp).
On macOS: `screencapture -x shot.png`. Take the design tokens from where the Product Knowledge says they live.
