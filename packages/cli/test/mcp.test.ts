import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Talks to `codeatlas mcp` exactly like an agent would: spawn over stdio with the official SDK client.
const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const PREFIX = 'codeatlas-mcp-test-';
let home = '';
let client: Client;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  return { text: r.content.map((c) => c.text).join('\n'), isError: Boolean(r.isError) };
};

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  client = new Client({ name: 'codeatlas-test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp', fixture], env: { ...process.env, CODEATLAS_HOME: home } as Record<string, string>, stderr: 'ignore' }),
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
  if (home.startsWith(os.tmpdir()) && path.basename(home).startsWith(PREFIX)) fs.rmSync(home, { recursive: true, force: true });
});

describe('the lean profile', () => {
  it('offers only the tools a coding agent needs, in a much smaller definition', async () => {
    const lean = new Client({ name: 'codeatlas-test', version: '1.0.0' });
    await lean.connect(new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp', fixture, '--profile', 'lean'], env: { ...process.env, CODEATLAS_HOME: home } as Record<string, string>, stderr: 'ignore' }));
    const { tools } = await lean.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['codeatlas_batch', 'codeatlas_context', 'codeatlas_data', 'codeatlas_impact', 'codeatlas_knowledge', 'codeatlas_plan', 'codeatlas_read_symbol', 'codeatlas_repo_map', 'codeatlas_tests', 'codeatlas_usages', 'codeatlas_verify', 'codeatlas_zoom']);
    expect(JSON.stringify(tools).length).toBeLessThan(6500);
    expect((await lean.callTool({ name: 'codeatlas_usages', arguments: { symbol: 'getInvoice' } })) as unknown as { content: Array<{ text: string }> }).toMatchObject({ content: [{ text: expect.stringContaining('server/app.js:9') }] });
    await lean.close();
  }, 60_000);
});

describe('codeatlas as an MCP server', () => {
  it('offers the tools an agent needs, with instructions', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'codeatlas_api', 'codeatlas_batch', 'codeatlas_call_graph', 'codeatlas_context', 'codeatlas_data', 'codeatlas_dismiss_finding', 'codeatlas_file_findings', 'codeatlas_find_symbol', 'codeatlas_flow', 'codeatlas_get_finding',
      'codeatlas_impact', 'codeatlas_knowledge', 'codeatlas_list_findings', 'codeatlas_note', 'codeatlas_outline', 'codeatlas_overview', 'codeatlas_plan', 'codeatlas_read_symbol', 'codeatlas_reopen_finding',
      'codeatlas_repo_map', 'codeatlas_rescan', 'codeatlas_review_changes', 'codeatlas_risk', 'codeatlas_tests', 'codeatlas_trace', 'codeatlas_usages', 'codeatlas_verify', 'codeatlas_zoom',
    ]);
    expect(tools.find((t) => t.name === 'codeatlas_overview')?.annotations?.readOnlyHint).toBe(true);
    expect(client.getInstructions()).toContain('read less');
    // The definitions are sent on every turn, so their size is part of the cost: keep them lean.
    expect(JSON.stringify(tools).length).toBeLessThan(13500);
  });

  it('gives an overview and lists the most serious findings first', async () => {
    const overview = await call('codeatlas_overview');
    expect(overview.text).toMatch(/Open findings: \d+/);
    const major = await call('codeatlas_list_findings', { severity: 'major' });
    expect(major.text).toContain('[Major] Circular import: py/jobs.py');
    expect(major.text).not.toContain('[Minor]');
  });

  it('shows the code behind a finding, with the flagged lines marked', async () => {
    const list = await call('codeatlas_list_findings', { kind: 'duplicate-code' });
    const id = /id: (\S+)/.exec(list.text)![1];
    const detail = await call('codeatlas_get_finding', { id });
    expect(detail.text).toContain('Evidence:');
    expect(detail.text).toContain('server/format.js');
    expect(detail.text).toMatch(/^>\s+\d+ \| function format(Total|Amount)/m);
  });

  it('answers who calls what, and finds symbols', async () => {
    const graph = await call('codeatlas_call_graph', { symbol: 'getInvoice', direction: 'callers' });
    expect(graph.text).toContain('Callers:');
    expect(graph.text).toContain('GET /api/invoices/:id handler');
    const found = await call('codeatlas_find_symbol', { query: 'invoice' });
    expect(found.text).toContain('getInvoice');
  });

  it('answers context questions in a few lines and says what it saved', async () => {
    const map = await call('codeatlas_repo_map', { budget: 600 });
    expect(map.text).toContain('server/handlers.js');
    const sym = await call('codeatlas_read_symbol', { symbol: 'createInvoice' });
    expect(sym.text).toMatch(/11 \| function createInvoice/);
    expect(sym.text).toContain('buildInvoice');
    expect(sym.text).toMatch(/\[~\d+ tokens/);
    expect((await call('codeatlas_outline', { path: 'server/handlers.js' })).text).toContain('function getInvoice(id)');
    expect((await call('codeatlas_trace', { from: 'createInvoice', to: 'buildInvoice' })).text).toContain('1 step');
    expect((await call('codeatlas_impact', { symbol: 'buildInvoice' })).text).toContain('createInvoice');
    expect((await call('codeatlas_context', { task: 'invoice' })).text).toContain('Entry points guessed');
    expect((await call('codeatlas_usages', { symbol: 'getInvoice' })).text).toContain('server/app.js:9');
    expect((await call('codeatlas_api', { route: 'GET /api/invoices/:id' })).text).toContain('Client calls (1)');
    expect((await call('codeatlas_tests', { target: 'getInvoice' })).text).toContain('Tests for getInvoice');
    const batch = await call('codeatlas_batch', { ops: [{ op: 'symbol', arg: 'getInvoice' }, { op: 'trace', arg: 'createInvoice', to: 'buildInvoice' }] });
    expect(batch.text).toContain('### trace createInvoice → buildInvoice');
    const again = await call('codeatlas_read_symbol', { symbol: 'createInvoice' });
    expect(again.text).toContain('unchanged, already shown in answer');
    expect(fs.readdirSync(home, { recursive: true }).map(String).some((f) => f.endsWith('agent-log.jsonl'))).toBe(true);
    expect((await call('codeatlas_overview')).text).toMatch(/This session: \d+ context answers/);
  });

  it('dismisses and reopens a finding, storing that outside the project', async () => {
    const list = await call('codeatlas_list_findings', { severity: 'major' });
    const id = /id: (\S+)/.exec(list.text)![1];
    expect((await call('codeatlas_dismiss_finding', { id, reason: 'false_positive', note: 'test' })).text).toContain('Dismissed');
    expect((await call('codeatlas_list_findings', { severity: 'major' })).text).not.toContain(id);
    expect((await call('codeatlas_list_findings', { severity: 'major', include_dismissed: true })).text).toContain('dismissed (false_positive)');
    const stored = fs.readdirSync(home, { recursive: true }).map(String);
    expect(stored.some((f) => f.endsWith('triage.json'))).toBe(true);
    expect(fs.existsSync(path.join(fixture, 'triage.json'))).toBe(false);
    expect((await call('codeatlas_reopen_finding', { id })).text).toContain('Reopened');
  });

  it('rescans, and reports errors as tool errors rather than crashing', async () => {
    expect((await call('codeatlas_rescan')).text).toMatch(/Rescanned \d+ files/);
    const bad = await call('codeatlas_get_finding', { id: 'nope' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('No finding with id');
  });
});
