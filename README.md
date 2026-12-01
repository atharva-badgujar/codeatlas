# codeatlas (working name)

Check what AI wrote, and see how your code really works. Architecture maps, request flows and change review for
TypeScript, JavaScript, React and Python, all in a dashboard you can read without a manual.

- **See it.** How the project fits together, what happens when a request arrives, and what a change touches, drawn from the code itself.
- **Check it.** After an AI edits your code, `codeatlas check` shows what it changed, what depends on that, and what it may have broken.
- **Local and read-only.** No account, no upload, no AI. The dashboard listens on `127.0.0.1` only, and nothing is
  ever written into your project.
- **Deterministic.** Same code in, same answer out. Every finding says how sure the tool is and shows its evidence.

## Install

You need [Node.js](https://nodejs.org) 20 or newer. Then:

```bash
npm install -g codeatlas      # not published yet: see "From a clone" below
codeatlas doctor              # optional: checks this machine is ready
```

Or run it without installing: `npx codeatlas`.

**From a clone** (until it is published):

```bash
git clone <this repo> && cd codeatlas
npm install && npm run build
npm install -g .              # puts `codeatlas` on your PATH
```

`python3` is only needed if your project has Python files, and `git` only for `check` and `review`.

## Use it

```bash
cd my-project
codeatlas                 # scan this folder and open the dashboard
```

That is the whole basic workflow. You get a plain-language summary in the terminal and the dashboard opens in your
browser: **System** (how it fits together), **Flows** (what happens on each request, with the code), **Review**,
and the issues found.

```bash
codeatlas check           # what did the latest change do? (after an AI edits your code)
codeatlas diagram         # draw the architecture as SVG, Mermaid or a Markdown document
codeatlas export          # save the whole dashboard as one .html file you can send to anyone (add --no-source to share structure only)
codeatlas context map     # for AI agents: short, token-budgeted answers (map, outline, symbol, usages, tests, api, task, trace, impact, verify)
codeatlas install claude --hooks   # connect Claude Code (also codex, cursor, copilot, opencode, all); user-level config only
codeatlas evidence import coverage/lcov.info   # tell answers what really ran in your tests
codeatlas bench           # measure how well codeatlas finds the code your own commits changed
codeatlas review --fail-on likely     # the same check for CI: exit code 1 if it adds a likely/certain problem
codeatlas scan            # scan only, write JSON (for scripts)
codeatlas view            # re-open the dashboard for the last scan or review
codeatlas --help
```

Mistype a command and it tells you what you probably meant.

`codeatlas review` needs no arguments. It compares, in this order: your uncommitted changes, otherwise this branch
against `main`/`master`, otherwise the last commit. Pass `--base <ref>` and `--head <ref|WORKTREE>` to choose yourself.
Results go to `~/.cache/codeatlas/<project>/`, never into your project (override with `--out`).

## What it looks like

Dark and sharp, with a control rail on the left and a status bar at the bottom: System · Flows · Maps · Review · Overview · Issues · Code · Graph · Agents (keys `1`–`9`, `?` for all shortcuts). It opens on **System**: click a box to see what it is, double-click to open the parts inside, then pick a route in **Flows** to follow a request step by step and read the code behind each step. **Maps** draws the neighbourhood of any function (what it calls, what calls it) or file (what it imports, what imports it): the quick way to see what a change could break.

| | |
|---|---|
| **Issues** work like GitHub Issues: a query bar (`is:open severity:major kind:duplicate file:src/`), open/dismissed lists, `j`/`k` to move | ![Issues](docs/screenshots/issues.png) |
| **An issue** shows why it was flagged, the code at every location, a prompt for your AI agent, and dismiss/reopen with a reason | ![Issue](docs/screenshots/issue.png) |
| **Code** is a file tree with issue badges and the findings annotated under the exact lines | ![Code](docs/screenshots/code.png) |
| **Graph** starts at folders; select one to focus, open it to go deeper. Also call graph, request flow and a folder map | ![Graph](docs/screenshots/graph.png) |
| **Folder map** splits the current folder by lines of code; colour is open issues per 1,000 lines. Click to go inside | ![Folder map](docs/screenshots/folder-map.png) |
| **Review** reads like a pull-request conversation | ![Review](docs/screenshots/review.png) |
| **Agents** gives the MCP setup for Claude Code, Codex, OpenCode and Cursor | ![Agents](docs/screenshots/agents.png) |

Press `/` (or Ctrl K) anywhere to jump to a file, function, route or issue. Every view, filter and selection is in the URL.

## Draw the architecture

```bash
codeatlas diagram > containers.svg                                  # containers, datastores and external APIs
codeatlas diagram --view components --container server --out docs/server.svg
codeatlas diagram --view flow --route "GET /api/items" --format mermaid
codeatlas diagram --view calls --function createInvoice             # what a function calls and what calls it
codeatlas diagram --view calls --function createInvoice --direction callers   # only what depends on it: the blast radius
codeatlas diagram --view imports --file src/api.ts --format mermaid # what a file imports and what imports it
codeatlas diagram --format md --out ARCHITECTURE.md                 # a whole architecture document
```

Without a name, `--view calls` and `--view imports` list the most connected functions or files to start from.

Containers are your apps, services and libraries; components are the folders inside them. Datastores and message
brokers appear only when a dependency file declares them, and other hosts only when the code calls them, so every box
and arrow has evidence behind it. SVG follows the viewer's light or dark setting (`--theme` forces one). Mermaid and
Markdown render on GitHub and GitLab. Tests and `fixtures/` folders are left out.

## Use it from an AI agent (MCP)

```bash
codeatlas mcp --print-config .      # prints the setup for each client
claude mcp add codeatlas -- codeatlas mcp /path/to/project      # Claude Code
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.codeatlas]
command = "codeatlas"
args = ["mcp", "/path/to/project"]
```

OpenCode (`opencode.json`): `"mcp": { "codeatlas": { "type": "local", "command": ["codeatlas", "mcp", "/path/to/project"], "enabled": true } }`.
Cursor and other clients: `{ "mcpServers": { "codeatlas": { "command": "codeatlas", "args": ["mcp", "/path/to/project"] } } }`.

Tools: `codeatlas_overview`, `codeatlas_list_findings`, `codeatlas_get_finding` (with the code at each location), `codeatlas_file_findings`,
`codeatlas_find_symbol`, `codeatlas_call_graph`, `codeatlas_rescan` (what got fixed, what is new), `codeatlas_review_changes`,
`codeatlas_dismiss_finding`, `codeatlas_reopen_finding`. The server never edits code; dismissals are saved in codeatlas's results folder,
which the viewer shares, so an issue an agent dismisses also disappears from the Issues tab.

## What it finds

Circular imports (deliberate function-level "lazy" imports are separated out), duplicate functions (identical after
renaming variables), possibly unused functions, client calls that no server route answers, and for a change: new and
resolved findings, removed functions that are still called, new routes nobody calls, and the blast radius of every
changed function through callers, routes and client calls.

Every finding is **certain**, **likely** or **possible**. "Possible" means a hint worth checking, not proof.

### Login and access problems

Code an AI writes for logging in is where small mistakes let the wrong person in, so codeatlas reads for them (JavaScript, TypeScript and Python;
kind `auth-issue`, filter the Issues tab with `kind:auth`). It reads the code; it never runs it and never sends anything anywhere.

| Check | Finds |
| --- | --- |
| `unawaited-check` | `if (bcrypt.compare(...))` without `await`: a promise is always true, so any password passes |
| `plain-password-compare` | `user.password === password`: passwords stored or compared as plain text |
| `weak-password-hash` | MD5 or SHA-1 used on a password |
| `jwt-unverified` | a token decoded but never verified, or verification switched off |
| `jwt-alg-none` | the "none" algorithm allowed, so unsigned tokens are accepted |
| `jwt-ignores-expiry` / `jwt-no-expiry` | expired tokens accepted, or tokens created that never expire |
| `hardcoded-secret` | a signing key or session secret written in the code, or a fixed fallback for it |
| `password-logged` | a password passed to `console.log`, a logger or `print` |
| `user-enumeration` | a login that answers "user not found" and "wrong password" differently |
| `login-over-get` | a login that takes the password in the URL |
| `unprotected-route` | a route that changes data with no login check, when the other routes in the same part of the project have one |

The last check compares routes with each other, so it says nothing for a project that checks nobody anywhere, and a check done somewhere the
tool cannot follow (a gateway, a decorator it does not recognise) shows up as a false alarm: dismiss it with a reason. These checks find
common mistakes; they are not a security audit.

## Known limits (read before trusting a result)

- **Unused functions are hints, not proof.** Dynamic calls, string-based dispatch and users outside the repo are
  invisible. Methods are never reported.
- **Many calls stay unresolved** on untyped objects (plain `.js` parameters, Python locals); about half of the calls
  in untyped JavaScript. They appear as dashed "unknown" links and are never guessed.
- **Router mount prefixes** (`app.use('/api/x', router)`) are not resolved yet, so routes link to client calls by
  path tail with lower confidence.
- **Duplicates** are exact or renamed copies only; near-duplicates are not detected.
- **Login checks are pattern-based, not a security audit.** They look for the common mistakes above; they do not follow data through the code,
  and they do not check dependencies for known vulnerabilities. There is no history view yet.
- **Browser testing is manual.** Pages are covered by server-rendering tests and the interactions (navigation, palette, drawer, theme) were
  checked in a real headless browser, but that check is a script outside the repository, not part of `npm test`.
- `review` exports both states of your project into the results folder (so the viewer can show exact code). Those
  copies are not deleted automatically; the command prints the path.

## For developers

```
packages/core          graph model, ids, merge
packages/analyzer-ts   ts-morph TS/JS analyzer (+ Express, node:http routes, fetch/axios calls)
packages/analyzer-py   stdlib `ast` helper (python/atlas_py.py) + Node wrapper
packages/adapters      client-call to route linker
packages/detectors     cycles, duplicates, unused functions, unmatched endpoints, login and access problems
packages/engine        scanRepo()
packages/review        git-based structural review (read-only git: archive, diff, ls-files)
packages/cli           the `codeatlas` command and the local viewer server
packages/ui            React + Cytoscape + d3 viewer
fixtures/              repos with planted problems (EXPECTED.json is the answer key)
docs/                  competitor notes, CI example
```

`npm test` runs analyzer tests, an end-to-end benchmark on `fixtures/fullstack`, review and CLI tests (in throwaway
git repositories under the OS temp folder), server-rendered UI tests, and a test where codeatlas analyses itself.
