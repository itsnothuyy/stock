# Workflow foundation evidence

Date: 2026-11-29. Scope: the initial local repository and development workflow only.

| Check | Observed result |
| --- | --- |
| `./node_modules/.bin/openspec --version` | `2.2.0` |
| `openspec init --tools codex --scope project --language English` | Created seven skills under `.agents/skills/` and `openspec/config.yaml`. |
| `npm ci --offline` | Installed 66 packages from the lockfile; audit reported zero vulnerabilities. |
| `npm run spec:status` | Exited 0; no active changes yet. |
| `npm run spec:validate` | Exited 0; no specs or changes exist to validate yet. |
| Local Markdown link check | Four authored documents checked; no broken local links. |

The working path is: the developer reads the Atlas design and current code, opens a bounded OpenSpec change, reviews its scenarios and tasks, implements and tests the change, then records observed results before archiving it. The committed skills and CLI make that path available in future Codex sessions. These setup checks establish that the workflow is installed and coherent; they do not establish any terminal behavior.

Remaining unknowns belong to implementation changes: live Binance data availability, the runtime stack and persistence details, chart integration, replay correctness, and the quality of the proposed research rule. The first change will turn the six BTCUSDT/1h checks into executable acceptance scenarios.
