import fs from 'node:fs';
import path from 'node:path';
import { indexKnowledge, type Ctx, type Knowledge, type Plan } from '@codeatlas/context';
import { fsSource, projectFiles } from '@codeatlas/engine';
import { workDir } from './paths';

/** Where a project's plan and notes live: the results folders, never the project. */
const notesFile = (project: string) => path.join(workDir(project, 'scan'), 'notes.json');
const planFile = (project: string) => path.join(workDir(project, 'review'), 'plan.json');

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};
const writeJson = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file); // atomic: the viewer, the MCP server and the CLI may all write
};

export const readNotes = (project: string): Knowledge[] => readJson<Knowledge[]>(notesFile(project), []);
export const addNote = (project: string, note: Knowledge): number => {
  const all = [...readNotes(project), note];
  writeJson(notesFile(project), all);
  return all.length;
};

export const readPlan = (project: string): (Plan & { at: string }) | undefined => readJson<(Plan & { at: string }) | undefined>(planFile(project), undefined);
export const savePlan = (project: string, plan: Plan): void => writeJson(planFile(project), { ...plan, at: new Date().toISOString() });

/** Everything known about the project: what is written down in it (indexed fresh each time) plus recorded notes. */
export function allKnowledge(project: string, ctx: Ctx): Knowledge[] {
  const files = projectFiles(project) ?? ctx.index.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name);
  const code = new Set(ctx.index.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name));
  return [...indexKnowledge(files, fsSource(project), code), ...readNotes(project)];
}
