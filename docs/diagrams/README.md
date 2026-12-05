# Architecture diagram snapshots

The active OpenSpec `design.md` shows the **intended** BTCUSDT/1h architecture. Files in this directory preserve **reviewed Mermaid snapshots** of GitDiagram output at a specific merged commit. GitHub renders the diagrams in these Markdown files. A GitDiagram URL can change when the service regenerates its map; each snapshot and its GitHub source links remain tied to one commit.

| Stage | Diagram | Review evidence |
| --- | --- | --- |
| Merged PR #4, REST backfill | [BTCUSDT/1h PR #4](btc-1h-pr4-418b71a.md) | [PR #4 diagram review](../evidence/gitdiagram-pr4.md) |
| Merged PR #6, ingest + SQLite checkpoint | [BTCUSDT/1h ingest](ingest-sqlite-2560412.md) | [Ingest checkpoint review](../evidence/ingest-sqlite-2560412.md) |

At each future checkpoint, regenerate GitDiagram **after the relevant PR is merged into `main`**. Save a new Markdown file with a `mermaid` code block instead of overwriting an older snapshot. Name it `<checkpoint>-<merge-sha-short>.md`, include the full merge SHA and GitDiagram URL in comments, and use commit-pinned GitHub links. Normalize exported HTML escapes so the Mermaid remains readable. In a matching `docs/evidence/` note, distinguish generated claims from code-verified connections and label planned or missing components. The [development workflow](../development-workflow.md) defines the checks and timing.

Next checkpoints: **rule + replay** after OpenSpec tasks 3.1–3.3, then **API + chart** after tasks 4.1–4.3. Add each as a new row only when its code is merged and its diagram has been compared with source and tests.
