# Working with Codex and OpenSpec

Use one bounded OpenSpec change for each meaningful feature or behavior change. Keep the change small enough to explain and verify before moving to the next one.

1. **Explore.** Read the affected code, the active specs, and the relevant [Atlas design](../../research/tbchart-system-atlas/docs/design/index.md). Trace input, state, transformation, and output. Record facts separately from assumptions. Use `openspec-explore` when the approach is unclear.
2. **Specify and design.** Use `openspec-propose` to create a proposal, requirement scenarios, design, and checked tasks. Compare the proposal with the Atlas, then review boundaries, failures, and expected evidence. The OpenSpec change becomes the local implementation contract; document any deliberate departure from the Atlas.
3. **Implement.** Use `openspec-apply-change` for one reviewed task at a time. Keep the diff focused. When the behavior is deterministic, establish an independent failing fixture or check before changing the implementation.
4. **Verify and review.** Run focused tests, integration tests at changed boundaries, and the relevant broader checks. Record commands and actual results. Review the diff against the OpenSpec scenarios and project invariants. `openspec validate --all` checks spec structure; it does not establish application correctness.
5. **Close and learn.** When the change passes, update its task record and archive it with `openspec-archive-change`. At a milestone boundary, add a brief evidence note: one input-to-output trace, what the tests prove, and what remains unknown. Then update the roadmap status.

In Codex desktop, select the named OpenSpec skill from Skills. In Codex CLI or IDE, use `$openspec-explore`, `$openspec-propose`, `$openspec-apply-change`, and `$openspec-archive-change`. The committed project-local skills are under `.agents/skills/`; `npm ci` installs the pinned CLI used by the npm scripts. Use `npm run spec:status` to resume an active change and `npm run spec:validate` to check its structure.

The next change is `btc-1h-vertical-slice`. Start by proposing its six acceptance scenarios from the [roadmap](roadmap.md); implementation and CI are planned within that change, when executable application checks exist.
