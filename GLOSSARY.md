# codeatlas

A local, read-only map of how a code project fits together, with findings about problems in it. Same code in, same answer out.

## Language

### The map

**Scan**:
One read-only pass over a project that produces its graph and findings.
_Avoid_: Analysis, run, index

**Graph**:
The map of a project: everything found in it and how the pieces connect.
_Avoid_: Model, tree, AST

**Node**:
One thing on the map: a file, a function, a route, a client call, or an unknown.
_Avoid_: Vertex, symbol, entity

**Route**:
A node for a URL a server answers, such as `GET /api/users`.
_Avoid_: Endpoint (that is the client side), handler

**Endpoint**:
A node for a place where client code calls a URL.
_Avoid_: Route (that is the server side), request, client call site

**Unknown**:
A node standing for a call the scan could not resolve. It keeps the gap visible instead of guessing.
_Avoid_: Unresolved, placeholder

**Edge**:
One connection between two nodes: an import, a call, a reference, a route handling, or a client call reaching a route.
_Avoid_: Link, dependency, arrow

**Confidence**:
How an edge was established: exact (resolved by the compiler), inferred, or heuristic (a best match).
_Avoid_: Certainty (that belongs to findings), score

**Reach**:
The nodes connected to a starting node within a number of steps, in the direction of its callers, its callees, or both.
_Avoid_: Blast radius (that is Reach applied to a change), neighbourhood, traversal

**Source**:
The text of the project's files, which the graph itself does not carry.
_Avoid_: Files, contents, code

### Architecture

**Container**:
A separately built or deployed part of the project: an app, a service or a shared library. Classified as backend (serves routes), client (makes client calls) or library.
_Avoid_: Service, app, package, module

**Component**:
A folder inside a container, the unit its internal structure is drawn with.
_Avoid_: Module, layer, part

**External**:
Something the project talks to but does not contain: a datastore, a message broker, or another host's API. Shown only with evidence from the code or a declared dependency.
_Avoid_: Third party, integration, dependency

**Flow**:
What happens when one route is hit: who calls it, which handler runs, and what that handler calls, drawn as a sequence between components.
_Avoid_: Trace, request path, journey

### Findings

**Finding**:
A possible problem the scan reports, with the code locations that show it.
_Avoid_: Issue (the viewer's word for a finding on screen), warning, alert

**Certainty**:
How sure the scan is that a finding is real: certain, likely, or possible. A possible finding is a hint, not proof.
_Avoid_: Confidence (that belongs to edges), probability

**Severity**:
How much a finding matters if it is real: major, minor, or nitpick. Independent of certainty.
_Avoid_: Priority, impact, level

**Import cycle**:
Files that import each other in a loop. Loops that only work because an import is deferred are reported separately and more softly.
_Avoid_: Circular dependency

**Unmatched endpoint**:
A client call to a URL that no route in the project answers.
_Avoid_: Dead call, orphan request

**Login problem**:
A finding (kind `auth-issue`) about logging in or about who may call a route: a password check that always passes, a token that is never verified, a route with no login check. One of several named checks (its `rule`); the rule is part of the finding's identity.
_Avoid_: Vulnerability, security bug (the checks find common mistakes, not a full audit)

**Dismissal**:
A person's decision that a finding needs no work, with a reason: false positive, won't fix, or intentional. Stored with the results, never in the project.
_Avoid_: Suppression, ignore, triage state

### Reviewing a change

**Review**:
A comparison of two states of a project that reports what the change added, removed, broke, and affects.
_Avoid_: Diff (only the raw text comparison), audit

**Blast radius**:
The functions, routes and client calls that depend on a changed function, up to three steps away.
_Avoid_: Impact (the Review's per-function summary of it), ripple

**Results folder**:
The place outside the project where a scan or review leaves its output, shared by the viewer and the MCP server.
_Avoid_: Cache, output dir, workdir
