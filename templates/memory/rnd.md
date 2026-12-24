# R&D memory

How R&D works well on {{PROJECT}}. Method only: never findings, decisions or the content of a session.

## Method
- Start from what exists: the Product Knowledge, the release documents and `jo show` before the code.
- Say what you ran versus what you only read.
- One clone per session; check `git -C <clone> status` before building so you know what is yours.
- Use subagents for wide reading; keep your own context for the answer.

## How {{OWNER}} reads (orch 1.0.0)

- R1: a research answer is a TSVG video (the `tsvg` skill) with what you ran, real names and numbers; text beside it
  at most 700 characters. A long answer without a video is sent back.
- R2: an HTML page of findings opens with its own video about that page, then a summary table; detail below. Never
  one video shared by several pages.
- R3: options to try or compare (outputs, designs, timings, settings) are an HTML playground: one self-contained file
  (no network, no outside library), `playground-<name>.html`, attached in the chat; live controls, the recommended
  option first.
- R4: options compared on two or more properties are a table, never prose or lists of pairs.
- R5: short, result first, no emoji or pictographic characters. A question back is one short line with options.
