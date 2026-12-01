import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rulesSnippet } from './agents';

/** One change to one file, shown before it is made. */
export interface Change {
  agent: string;
  file: string;
  action: 'create' | 'update' | 'remove' | 'run';
  detail: string;
  apply: () => void;
}

const MARK = 'codeatlas-managed';
const home = (): string => process.env.CODEATLAS_INSTALL_HOME ?? os.homedir();

const readJson = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};
/** Writes beside, then renames: a crash never leaves half a config file. Keeps one backup of what was there. */
const writeFile = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && !fs.existsSync(`${file}.codeatlas-backup`)) fs.copyFileSync(file, `${file}.codeatlas-backup`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};
const writeJson = (file: string, value: unknown): void => writeFile(file, `${JSON.stringify(value, null, 2)}\n`);

/** `[cmd, ...args]` for running the MCP server; no project folder: the agent starts it in the project it is working on. */
const serverArgs = (command: string[]): { cmd: string; args: string[] } => ({ cmd: command[0], args: [...command.slice(1), 'mcp', '--profile', 'lean'] });

const SKILL = (command: string) => `---
name: codeatlas
description: Use codeatlas (a local, deterministic code map) to understand, change and verify code in this repository with far fewer tokens. Use it before grepping or reading whole files, before changing shared code, and before saying a change is done.
---

${rulesSnippet(command)}
## When to use what

- Starting a task: \`codeatlas_context\` with the task in words (or \`codeatlas_repo_map\` to orient). Then read only what it points to.
- Before changing a function used elsewhere: \`codeatlas_impact\`, and \`codeatlas_plan\` with the goal and the symbols you will change.
- Long function: \`codeatlas_read_symbol\` with \`mode: "skeleton"\`, or \`codeatlas_batch\` with \`flow\`.
- Database work: \`codeatlas_data\` shows which code reads and writes each table.
- Finished editing: \`codeatlas_verify\`. Fix what it lists (callers of changed signatures, files that usually change together, edits outside the plan) and run the tests it names.
- Learned something non-obvious: \`codeatlas_note\` with the code it is about, so the next session knows.

Answers tagged [observed] come from test coverage, [history] from git; untagged structure is static analysis.
Calls such as obj.fn() and dynamic calls are not always resolved: "no callers" is not proof that nothing uses the code.
`;

/** The changes `codeatlas install <agent>` would make, for the agents asked for. Nothing is written until `apply()`. */
export function installChanges(agents: string[], command: string[], options: { hooks?: boolean } = {}): Change[] {
  const { cmd, args } = serverArgs(command);
  const H = home();
  const out: Change[] = [];
  const want = (a: string) => agents.includes(a) || agents.includes('all');
  const shown = [cmd, ...args].map((p) => (/\s/.test(p) ? JSON.stringify(p) : p)).join(' ');
  const shellCommand = command[0] === 'codeatlas' ? 'codeatlas' : command.map((p) => (/\s/.test(p) ? JSON.stringify(p) : p)).join(' ');

  if (want('claude')) {
    const claudeBin = process.env.CODEATLAS_CLAUDE_BIN ?? 'claude';
    const hasCli = spawnSync(claudeBin, ['--version'], { encoding: 'utf8' }).status === 0;
    if (hasCli) {
      out.push({ agent: 'Claude Code', file: '(claude mcp add)', action: 'run', detail: `${claudeBin} mcp add --scope user codeatlas -- ${shown}`, apply: () => {
        spawnSync(claudeBin, ['mcp', 'remove', '--scope', 'user', 'codeatlas'], { encoding: 'utf8' });
        const r = spawnSync(claudeBin, ['mcp', 'add', '--scope', 'user', 'codeatlas', '--', cmd, ...args], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`claude mcp add failed: ${(r.stderr || r.stdout).trim()}`);
      } });
    } else {
      // User-scope MCP servers live in ~/.claude.json.
      const file = path.join(H, '.claude.json');
      out.push({ agent: 'Claude Code', file, action: fs.existsSync(file) ? 'update' : 'create', detail: `mcpServers.codeatlas = ${shown}`, apply: () => {
        const j = readJson(file);
        j.mcpServers = { ...(j.mcpServers as object), codeatlas: { type: 'stdio', command: cmd, args } };
        writeJson(file, j);
      } });
    }
    const skill = path.join(H, '.claude', 'skills', 'codeatlas', 'SKILL.md');
    out.push({ agent: 'Claude Code', file: skill, action: fs.existsSync(skill) ? 'update' : 'create', detail: 'skill: when and how to use codeatlas', apply: () => writeFile(skill, SKILL(shellCommand)) });
    if (options.hooks) {
      const settings = path.join(H, '.claude', 'settings.json');
      out.push({ agent: 'Claude Code', file: settings, action: fs.existsSync(settings) ? 'update' : 'create', detail: 'SessionStart hook: a ~600-token repo map at the start of each session in a git repository', apply: () => {
        const j = readJson(settings);
        const hooks = (j.hooks ?? {}) as Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number }> }>>;
        const keep = (hooks.SessionStart ?? []).filter((g) => !g.hooks.some((h) => h.command.includes(MARK)));
        hooks.SessionStart = [...keep, { hooks: [{ type: 'command', command: `${shellCommand} hook session-start # ${MARK}`, timeout: 20 }] }];
        j.hooks = hooks;
        writeJson(settings, j);
      } });
    }
  }
  if (want('codex')) {
    const file = path.join(H, '.codex', 'config.toml');
    out.push({ agent: 'Codex', file, action: fs.existsSync(file) ? 'update' : 'create', detail: '[mcp_servers.codeatlas]', apply: () => {
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const without = text.replace(/\n?# codeatlas-managed start[\s\S]*?# codeatlas-managed end\n?/, '\n').replace(/\n{3,}/g, '\n\n');
      const block = `# ${MARK} start\n[mcp_servers.codeatlas]\ncommand = ${JSON.stringify(cmd)}\nargs = ${JSON.stringify(args)}\n# ${MARK} end\n`;
      writeFile(file, `${without.trimEnd()}${without.trim() ? '\n\n' : ''}${block}`);
    } });
  }
  if (want('cursor')) {
    const file = path.join(H, '.cursor', 'mcp.json');
    out.push({ agent: 'Cursor', file, action: fs.existsSync(file) ? 'update' : 'create', detail: 'mcpServers.codeatlas', apply: () => {
      const j = readJson(file);
      j.mcpServers = { ...(j.mcpServers as object), codeatlas: { command: cmd, args } };
      writeJson(file, j);
    } });
  }
  if (want('copilot')) {
    const dir = process.platform === 'darwin' ? path.join(H, 'Library', 'Application Support', 'Code', 'User') : process.platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(H, 'AppData', 'Roaming'), 'Code', 'User') : path.join(H, '.config', 'Code', 'User');
    const file = path.join(dir, 'mcp.json');
    out.push({ agent: 'GitHub Copilot (VS Code)', file, action: fs.existsSync(file) ? 'update' : 'create', detail: 'servers.codeatlas', apply: () => {
      const j = readJson(file);
      j.servers = { ...(j.servers as object), codeatlas: { type: 'stdio', command: cmd, args } };
      writeJson(file, j);
    } });
  }
  if (want('opencode')) {
    const file = path.join(H, '.config', 'opencode', 'opencode.json');
    out.push({ agent: 'OpenCode', file, action: fs.existsSync(file) ? 'update' : 'create', detail: 'mcp.codeatlas', apply: () => {
      const j = readJson(file);
      if (!j.$schema) j.$schema = 'https://opencode.ai/config.json';
      j.mcp = { ...(j.mcp as object), codeatlas: { type: 'local', command: [cmd, ...args], enabled: true } };
      writeJson(file, j);
    } });
  }
  return out;
}

/** The reverse of every install change: codeatlas entries removed, everything else left as it was. */
export function uninstallChanges(agents: string[]): Change[] {
  const H = home();
  const want = (a: string) => agents.includes(a) || agents.includes('all');
  const out: Change[] = [];
  const dropKey = (agent: string, file: string, key: string) => {
    if (!fs.existsSync(file)) return;
    const j = readJson(file);
    const holder = j[key] as Record<string, unknown> | undefined;
    if (!holder?.codeatlas) return;
    out.push({ agent, file, action: 'update', detail: `remove ${key}.codeatlas`, apply: () => {
      const k = readJson(file);
      delete (k[key] as Record<string, unknown>).codeatlas;
      writeJson(file, k);
    } });
  };
  if (want('claude')) {
    const claudeBin = process.env.CODEATLAS_CLAUDE_BIN ?? 'claude';
    if (spawnSync(claudeBin, ['--version'], { encoding: 'utf8' }).status === 0) {
      out.push({ agent: 'Claude Code', file: '(claude mcp remove)', action: 'run', detail: `${claudeBin} mcp remove --scope user codeatlas`, apply: () => void spawnSync(claudeBin, ['mcp', 'remove', '--scope', 'user', 'codeatlas'], { encoding: 'utf8' }) });
    } else dropKey('Claude Code', path.join(H, '.claude.json'), 'mcpServers');
    const skillDir = path.join(H, '.claude', 'skills', 'codeatlas');
    if (fs.existsSync(skillDir)) out.push({ agent: 'Claude Code', file: skillDir, action: 'remove', detail: 'skill', apply: () => fs.rmSync(skillDir, { recursive: true, force: true }) });
    const settings = path.join(H, '.claude', 'settings.json');
    if (fs.existsSync(settings) && fs.readFileSync(settings, 'utf8').includes(MARK)) {
      out.push({ agent: 'Claude Code', file: settings, action: 'update', detail: 'remove the SessionStart hook', apply: () => {
        const j = readJson(settings);
        const hooks = j.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
        hooks.SessionStart = (hooks.SessionStart ?? []).filter((g) => !g.hooks.some((h) => h.command.includes(MARK)));
        if (hooks.SessionStart.length === 0) delete hooks.SessionStart;
        writeJson(settings, j);
      } });
    }
  }
  if (want('codex')) {
    const file = path.join(H, '.codex', 'config.toml');
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(MARK)) {
      out.push({ agent: 'Codex', file, action: 'update', detail: 'remove [mcp_servers.codeatlas]', apply: () => writeFile(file, fs.readFileSync(file, 'utf8').replace(/\n?# codeatlas-managed start[\s\S]*?# codeatlas-managed end\n?/, '\n').replace(/\n{3,}/g, '\n\n')) });
    }
  }
  if (want('cursor')) dropKey('Cursor', path.join(H, '.cursor', 'mcp.json'), 'mcpServers');
  if (want('opencode')) dropKey('OpenCode', path.join(H, '.config', 'opencode', 'opencode.json'), 'mcp');
  if (want('copilot')) {
    const dir = process.platform === 'darwin' ? path.join(H, 'Library', 'Application Support', 'Code', 'User') : process.platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(H, 'AppData', 'Roaming'), 'Code', 'User') : path.join(H, '.config', 'Code', 'User');
    dropKey('GitHub Copilot (VS Code)', path.join(dir, 'mcp.json'), 'servers');
  }
  return out;
}
