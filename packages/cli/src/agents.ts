/** Text for people setting codeatlas up with an AI coding agent. Printed, never written into the project. */

/** The agents we give a setup for, and the file each reads for project instructions. */
export const AGENTS = {
  claude: { name: 'Claude Code', rules: 'CLAUDE.md' },
  codex: { name: 'Codex', rules: 'AGENTS.md' },
  opencode: { name: 'OpenCode', rules: 'AGENTS.md' },
  antigravity: { name: 'Antigravity', rules: 'AGENTS.md (or the rules file your Antigravity workspace uses)' },
  cursor: { name: 'Cursor', rules: '.cursor/rules/codeatlas.mdc' },
} as const;

export type AgentId = keyof typeof AGENTS;

/**
 * The instruction block to paste into an agent's rules file. Short on purpose: it is read on every task, so its own size
 * counts against the tokens it is meant to save. It names the MCP tools and the shell commands, so it works either way.
 */
export function rulesSnippet(command = 'codeatlas'): string {
  return `## Navigating this repo: use codeatlas before grep or reading files

codeatlas is a local code map (no AI). Each answer is a few hundred tokens and ends with what reading the files whole would cost.
Use it for orientation and tracing; read files directly only for the lines you are about to edit.

| Need | MCP tool | Shell |
|---|---|---|
| Starting code for a task | codeatlas_context | ${command} context task "describe it" [--budget N] |
| Layout, drilling down | codeatlas_zoom / codeatlas_repo_map | ${command} context zoom [id] / context map |
| One function (or its skeleton) | codeatlas_read_symbol | ${command} context symbol NAME [--skeleton] |
| Every use of X (instead of grep) | codeatlas_usages | ${command} context usages X |
| What breaks if I change X | codeatlas_impact | ${command} context impact X |
| Tables and who reads/writes them | codeatlas_data | ${command} context data [table] |
| Tests covering X, and how to run them | codeatlas_tests | ${command} context tests X |
| Decisions, owners, notes about X | codeatlas_knowledge | ${command} context knowledge X |
| Before editing | codeatlas_plan | ${command} plan "goal" --symbols a,b |
| Several questions at once (also flow, risk, api, trace) | codeatlas_batch | (run them together) |
| Did my edit break anything | codeatlas_verify | ${command} context verify |

Rules: run impact before changing a function used in more than one place, and verify before you say you are done (it lists
callers to update after a signature change, new problems, and the tests to run). Calls are read from the code as written, so dynamic
calls and calls from outside the repo are not seen; "possible" findings are hints, not proof.
`;
}

/** The Cursor rules file needs front matter; the other agents take the plain block. */
export function rulesFor(agent: AgentId, command?: string): string {
  const body = rulesSnippet(command);
  return agent === 'cursor' ? `---\ndescription: Navigate the repo with codeatlas before grep or reading files\nalwaysApply: true\n---\n\n${body}` : body;
}
