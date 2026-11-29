# Working with Codex and OpenSpec

Use one bounded OpenSpec change for each meaningful feature or behavior change. Keep the change small enough to explain and verify before moving to the next one.

1. **Explore.** Read the affected code, the active specs, and the relevant [Atlas design](../../research/tbchart-system-atlas/docs/design/index.md). Trace input, state, transformation, and output. Record facts separately from assumptions. Use `openspec-explore` when the approach is unclear.
2. **Specify and design.** Use `openspec-propose` to create a proposal, requirement scenarios, design, and checked tasks. Compare the proposal with the Atlas, then review boundaries, failures, and expected evidence. The OpenSpec change becomes the local implementation contract; document any deliberate departure from the Atlas. A Mermaid diagram in the design shows the intended path, not observed implementation.
3. **Implement.** Use `openspec-apply-change` for one reviewed task at a time. Keep the diff focused. When the behavior is deterministic, establish an independent failing fixture or check before changing the implementation.
4. **Verify and review.** Run focused tests, integration tests at changed boundaries, and the relevant broader checks. Record commands and actual results. Review the diff against the OpenSpec scenarios and project invariants. At the GitDiagram checkpoints below, compare the generated map with source and tests. `openspec validate --all` checks spec structure; it does not establish application correctness.
5. **Close and learn.** When the change passes, update its task record and archive it with `openspec-archive-change`. At a milestone boundary, add a brief evidence note: one input-to-output trace, what the tests prove, and what remains unknown. Then update the roadmap status.

### GitDiagram review checkpoints

The Atlas Terminal repository starts local. Before the first code checkpoint, restore GitHub CLI authentication, review tracked files for public disclosure, create its public GitHub remote, and push a verified commit to `main`. [GitDiagram](https://gitdiagram.com/visualize-codebase) reads the pushed repository; it cannot show an uncommitted local change. Do not treat a diagram generated from the current documentation-only repository as an implementation map.

For `btc-1h-vertical-slice`, review GitDiagram after (1) ingest + SQLite, (2) pure rule + replay, and (3) local API + chart. At each checkpoint:

1. Run the relevant checks and review the code diff against the active OpenSpec scenarios.
2. Push the verified commit to the public repository's default `main` branch, open `https://gitdiagram.com/<owner>/<repo>`, and use **Regenerate** to inspect the latest pushed code.
3. In the milestone evidence note under `docs/evidence/`, record the diagram URL, pushed commit SHA, one concrete input-to-output path and its source/test references, and any missing or incorrect connections. Check each discrepancy against the code. Fix a real code or design mismatch; record a diagram omission as a tool limitation.

GitDiagram is a review aid. Its overview may omit details, and its availability does not replace executable checks or any of the six MVP acceptance criteria. If generation is unavailable, record that fact and continue code and test review; revisit the diagram at the next checkpoint.

In Codex desktop, select the named OpenSpec skill from Skills. In Codex CLI or IDE, use `$openspec-explore`, `$openspec-propose`, `$openspec-apply-change`, and `$openspec-archive-change`. The committed project-local skills are under `.agents/skills/`; `npm ci` installs the pinned CLI used by the npm scripts. Use `npm run spec:status` to resume an active change and `npm run spec:validate` to check its structure.

The active change is `btc-1h-vertical-slice`. Its planning artifacts cover the six acceptance scenarios from the [roadmap](roadmap.md); implementation and CI remain future tasks within that change.
