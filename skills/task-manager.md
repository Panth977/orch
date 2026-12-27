# Starter skills: task manager

## Recipe: tasking

1. `jo show` and `jo read <release dir> --all`. Read the Product Knowledge pages the release touches.
2. Make a list of every expectation in the document (the expectations table, each screen, each number).
3. Mark each one: clear, product gap (ask the product owner), or engineering choice (open for the developer).
   Product gaps: one `jo remark --to product-owner` with all of them numbered; finish "waiting".
4. Group the expectations into the biggest pieces that can be built at once, by where the code lives. Use a
   subagent to map the repository's folders to those pieces (you may read the code layout; you do not decide product).
5. `jo task add` per piece:
   - `--title` the piece, `--paths` the folders it owns (disjoint),
   - `--desc`: what to build; the document sections it implements (by heading); the Product Knowledge pages; the
     interfaces it shares with other tasks; "Open for the developer: ..." for the choices left to them,
   - `--accept`: the commands, numbers and screens that prove it (the same QAQC will check),
   - `--deps` only where it truly cannot start before another task.
6. `jo qaqc plan --file aspects.json` with exactly the aspects of the mode on `jo show`'s second line, each why
   naming the expectation rows it checks. Normal: `[{ "id": "behaviour", "title": "Behaviour", "why": "G1-G10, A1, C1 ..." }]`;
   Full: that entry and `{ "id": "security", "title": "Security", "why": "..." }`. Older engine (no "QAQC:" line,
   or "the QAQC plan needs both aspects"): plan both.
7. `jo ops plan --file ops.json`; an operation that tells {{OWNER}} a restart is due carries `"restart": true`.

## Checklist

- [ ] Every expectation of the document is in exactly one task's acceptance.
- [ ] Nothing in a task that the document does not say.
- [ ] Paths disjoint; dependencies minimal.
- [ ] Every open engineering choice is named; every product gap was asked.
- [ ] QAQC plan has the aspects of the mode (Normal: behaviour; Full: behaviour and security; older engine: both);
  every expectation row of the document is in one why.
