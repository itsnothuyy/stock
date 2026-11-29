# Atlas Terminal

This is the separate development project for an independent, local, single-user crypto research terminal. The [TBChart System Atlas design](../research/tbchart-system-atlas/docs/design/index.md) is its research and design reference. The terminal will use public Binance Spot data and simulated orders; it does not reproduce TBChart's private implementation.

This repository currently contains the development workflow only. No terminal service, client, database schema, or live market-data integration has been implemented.

## Start here

1. Read the [roadmap](docs/roadmap.md) for the MVP gate and later milestones.
2. Read the [development workflow](docs/development-workflow.md) before starting a change.
3. Read [AGENTS.md](AGENTS.md) for the invariants that apply throughout the project.

OpenSpec is a project-local development dependency. From this directory:

```sh
npm ci
npm run spec:status
npm run spec:validate
```

The first implementation change will be `btc-1h-vertical-slice`. In Codex desktop, select `openspec-propose` from Skills. In Codex CLI or IDE, invoke `$openspec-propose`. Its proposal must turn the six MVP checks in the roadmap into observable scenarios before implementation begins.

The Atlas lives alongside this repository in the current workspace. Its links are local planning references. Each approved OpenSpec change must state the behavior it needs inside this repository so that the implementation does not depend on the Atlas directory at runtime.
