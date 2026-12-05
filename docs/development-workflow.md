# Working with Codex and OpenSpec

Use one bounded OpenSpec change for each meaningful feature or behavior change. Keep the change small enough to explain and verify before moving to the next one.

1. **Explore.** Read the affected code, the active specs, and the relevant [Atlas design](../../research/tbchart-system-atlas/docs/design/index.md). Trace input, state, transformation, and output. Record facts separately from assumptions. Use `openspec-explore` when the approach is unclear.
2. **Specify and design.** Use `openspec-propose` to create a proposal, requirement scenarios, design, and checked tasks. Compare the proposal with the Atlas, then review boundaries, failures, and expected evidence. The OpenSpec change becomes the local implementation contract; document any deliberate departure from the Atlas. A Mermaid diagram in the design shows the intended path, not observed implementation.
3. **Implement.** Use `openspec-apply-change` for one reviewed task at a time. Keep the diff focused. When the behavior is deterministic, establish an independent failing fixture or check before changing the implementation.
4. **Verify and review.** Run focused tests, integration tests at changed boundaries, and the relevant broader checks. Record commands and actual results. Review the diff against the OpenSpec scenarios and project invariants. Put each bounded implementation request on its own branch and open one GitHub PR for review; keep follow-up fixes for that request in the same PR. Do not merge until the user has reviewed it. At the GitDiagram checkpoints below, compare the generated map with source and tests. `openspec validate --all` checks spec structure; it does not establish application correctness.
5. **Close and learn.** When the change passes, update its task record and archive it with `openspec-archive-change`. At a milestone boundary, add a brief evidence note: one input-to-output trace, what the tests prove, and what remains unknown. Then update the roadmap status.

### GitDiagram review checkpoints

Before the first code checkpoint, verify GitHub CLI authentication, review tracked files for public disclosure, and push a verified branch to the public GitHub remote. [GitDiagram](https://gitdiagram.com/visualize-codebase) reads pushed repository code; it cannot show an uncommitted local change. Do not treat a diagram generated from the current documentation-only `main` as an implementation map.

For `btc-1h-vertical-slice`, review GitDiagram after (1) ingest + SQLite, (2) pure rule + replay, and (3) local API + chart. At each checkpoint:

1. Run the relevant checks and review the code diff against the active OpenSpec scenarios.
2. Open the checkpoint PR and let the user review the code and test evidence. After that PR is merged into public `main`, open `https://gitdiagram.com/<owner>/<repo>` and use **Regenerate** to inspect the merged code. If the PR remains open, record the GitDiagram review as pending rather than using an older `main` diagram as evidence for the new code.
3. Save a reviewed Mermaid export under `docs/diagrams/` as a new `<checkpoint>-<merge-sha-short>.md` file with a `mermaid` code block. Include the GitDiagram URL and full merge commit in comments, normalize export escaping, pin source links to that commit, and visually distinguish implemented and planned paths. Keep older snapshots so changes remain reviewable. See the [diagram index](diagrams/README.md).
4. In the matching milestone evidence note under `docs/evidence/`, record the diagram URL, pushed merge commit SHA, one concrete input-to-output path and its source/test references, and any missing or incorrect connections. Check each discrepancy against the code. Fix a real code or design mismatch; record a diagram omission as a tool limitation.

GitDiagram is a review aid. Its overview may omit details, and its availability does not replace executable checks or any of the six MVP acceptance criteria. If generation is unavailable, record that fact and continue code and test review; revisit the diagram at the next checkpoint.

When a useful interim map or focused rule flow is supplied after a merged PR, preserve it with the same pinned-commit and evidence conventions. Label it interim and keep the scheduled checkpoint open. The PR #8 [architecture map](diagrams/zone-rule-e48050c.md) and [one-candle rule flow](diagrams/zone-rule-flow-e48050c.md) show this pattern; task 3.4 still follows durable checkpoint and replay work in tasks 3.2–3.3.

In Codex desktop, select the named OpenSpec skill from Skills. In Codex CLI or IDE, use `$openspec-explore`, `$openspec-propose`, `$openspec-apply-change`, and `$openspec-archive-change`. The committed project-local skills are under `.agents/skills/`; `npm ci` installs the pinned CLI used by the npm scripts. Use `npm run spec:status` to resume an active change and `npm run spec:validate` to check its structure.

The active change is `btc-1h-vertical-slice`. Its planning artifacts cover the six acceptance scenarios from the [roadmap](roadmap.md). CI checks fixture structure, SQLite storage, controlled REST backfill, fake WebSocket coordination, the pure zone rule, type safety, the client build, and OpenSpec validity. Durable rule state, correction replay, and the six end-to-end MVP acceptance checks remain separate tasks within that change. The service normally synchronizes in the background; `ATLAS_MARKET_DATA=off npm run dev` runs offline, and `npm run sync:once` performs one bounded REST pass only while the service is stopped.
