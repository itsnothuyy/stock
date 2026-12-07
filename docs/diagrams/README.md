# Architecture diagram snapshots

The active OpenSpec `design.md` shows the **intended** BTCUSDT/1h architecture. Files in this directory preserve **reviewed Mermaid snapshots** of GitDiagram output at a specific merged commit. GitHub renders the diagrams in these Markdown files. A GitDiagram URL can change when the service regenerates its map; each snapshot and its GitHub source links remain tied to one commit.

| Stage | Diagram | Review evidence |
| --- | --- | --- |
| Merged PR #4, REST backfill | [BTCUSDT/1h PR #4](btc-1h-pr4-418b71a.md) | [PR #4 diagram review](../evidence/gitdiagram-pr4.md) |
| Merged PR #6, ingest + SQLite checkpoint | [BTCUSDT/1h ingest](ingest-sqlite-2560412.md) | [Ingest checkpoint review](../evidence/ingest-sqlite-2560412.md) |
| Merged PR #8, pure zone rule (interim) | [Architecture map](zone-rule-e48050c.md) · [one-candle rule flow](zone-rule-flow-e48050c.md) | [PR #8 diagram review](../evidence/zone-rule-e48050c.md) |
| Merged PR #10, durable zone projection (interim) | [Architecture map](zone-projection-ebb3f03.md) | [PR #10 diagram review](../evidence/zone-projection-ebb3f03.md) |
| Merged PR #12, rule + replay checkpoint | [Architecture map](rule-replay-75dbbeb.md) | [Rule and replay review](../evidence/rule-replay-75dbbeb.md) |
| Merged PR #14, local API + SSE (interim) | [Architecture map](local-api-sse-9887d7a.md) | [PR #14 diagram review](../evidence/local-api-sse-9887d7a.md) |
| Merged PR #16, manual candle-zone chart (interim) | [Architecture map](chart-pr16-0d8fbf2.md) | [PR #16 diagram review](../evidence/chart-pr16-0d8fbf2.md) |

At each future checkpoint, regenerate GitDiagram **after the relevant PR is merged into `main`**. Save a new Markdown file with a `mermaid` code block instead of overwriting an older snapshot. Name it `<stage>-<merge-sha-short>.md`, include the full merge SHA and GitDiagram URL in comments, and use commit-pinned GitHub links. Normalize exported HTML escapes so the Mermaid remains readable. In a matching `docs/evidence/` note, distinguish generated claims from code-verified connections and label planned or missing components. A useful interim diagram after a merged PR can be saved the same way; it does not advance a later OpenSpec checkpoint. The [development workflow](../development-workflow.md) defines the checks and timing.

Next checkpoint: **API + chart** after task 4.3. Regenerate GitDiagram from the merged `main`, save a new commit-pinned snapshot and evidence note, and keep the PR #14 and #16 interim rows for comparison. Task 4.4 remains open until that review is complete.
