# Competitor check (2026-10-27)

Source: each vendor's public homepage, read once. These are **marketing claims, not verified behaviour**; no product was
installed or run. Re-check before relying on any row.

| Tool | What it says it does | Visualisation / structure | Dead or duplicate code | Runs locally / self-hosted | AI or rules |
|---|---|---|---|---|---|
| **CodeRabbit** | AI pull-request review, suggested fixes, "CodeRabbit Secure" (AI deep scan, dependency vulnerabilities, can open fix PRs) | "Change Stack": semantic diffs, blast-radius context, architectural diagrams. A "Codegraph" component "builds a deterministic map of every possible node affected by the change" | Not mentioned | Not mentioned (GitHub / GitLab) | AI, multiple models, agentic |
| **DeepSource** | PR review with 5,000+ deterministic rules plus an AI review agent, autofix, secrets detection, dependency scanning with reachability and taint analysis, compliance reports, PR gates, MCP server for coding agents, GraphQL API | No dependency graph or structure map described (PR dashboard, codebase health view) | Not mentioned | Not mentioned (GitHub, GitLab, Bitbucket, Azure) | Hybrid: rules + AI |
| **CodeAnt AI** | "Agentic security platform": AI code review, SAST, SCA, secrets, SBOM, cloud and IaC scanning, DAST, AI pentesting, SOC 2 | "See the attack path"; no structure map described | "Code Quality" listed, no detail | Enterprise self-hosted / air-gapped options reported by third parties | AI-centred |
| **CodeBoarding** (open source) | LSP-based static analysis, LLM groups results into components, Mermaid architecture diagrams, incremental updates, GitHub Action | Architecture diagrams, nested components | No | Local CLI, needs an LLM provider | Static analysis + LLM |

## What this changes

- **Correction to an earlier statement.** I previously said none of the review bots showed a structural map. CodeRabbit now
  advertises a deterministic "Codegraph", blast-radius context and architectural diagrams, and DeepSource has an MCP server for coding
  agents. "Deterministic graph" and "MCP for agents" are therefore **not unique** differentiators; they are table stakes within a year.
- **Still not claimed by any of the four (from their homepages):** an open-source, fully local tool with whole-repo interactive
  views (folder map, dependency graph, call graph, request flow) *and* duplicate-code / dead-code / circular-import findings with
  stated certainty, plus client-to-server request-flow linking across languages.
- **Where codeatlas must beat them to matter:** accuracy of the findings (precision/recall on public benchmarks), whole-repo
  exploration rather than per-PR comments, zero data leaving the machine, and being free to run in CI.
- **Do not compete on:** AI review comments, autofix, compliance, pentesting. Those are funded, crowded and not the goal.
