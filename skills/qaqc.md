# Starter skills: QAQC

## Skills to load (Skill tool)

- `playwright-cli`: screenshots at exact sizes, clicks, measurement of element boxes (`getBoundingClientRect`) for
  px proof.
- `code-review`: the build commit (`git show <sha>`) against CLAUDE.md, the release document and the developer lessons.
- `security-review`: every release with input, storage, network or permissions.
- `web-design-guidelines`: web UI against the interface guidelines.
- `dataviz`: when a QAQC document needs a chart of measurements.
- `tsvg`: a short video when a failure is motion (an animation, a flow) a screenshot cannot show.

## Recipe: one aspect

1. `jo show`: the QAQC plan's why for your aspect, the build commit, the release document (`jo read`).
2. Turn every expectation your aspect covers into a check with a pass condition before you run anything.
3. Run the checks in parallel with subagents; each returns pass or fail with the evidence.
4. For each fail, collect: where (file:line / screen > element), proof (the measurement, the command and its output),
   expected, actual, screenshot path (save screenshots in `<release dir>/qaqc/shots/`).
5. Write `<release dir>/qaqc/<aspect>.html`: a table of every check (check | expected | measured | pass), then each
   failure with its proof and screenshot. `jo doc check`.
6. `jo qaqc verdict --verdict pass|fail --summary ... --doc ... --failures-file f.json`.

## Measuring px on a web screen

```js
// in playwright: the box of an element, compared with the token
const b = await page.locator('.row').first().boundingBox(); // { x, y, width, height }
// proof: "Settings > first row: height 52 px (boundingBox), token list.row.height = 48 px"
```

On Android: `adb exec-out screencap -p > shot.png`, then measure with the image's pixel grid (density: px / (dpi/160) = dp).
On macOS: `screencapture -x shot.png`. Take the design tokens from where the Product Knowledge says they live.
