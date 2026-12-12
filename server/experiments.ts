// Read the existing DimOS autoresearch Session format. Never execute its evaluator or edit a trial.
type Row = Record<string, unknown>;
const MAX_FILE = 2 * 1024 * 1024;
const json = (value: unknown, status = 200) => Response.json(value, {status, headers: {'cache-control': 'no-store'}});
const object = (value: unknown): Row => {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Expected an object');
  return value as Row;
};
async function read(path: string): Promise<string> {
  const file = await Deno.open(path, {read: true});
  try {
    if ((await file.stat()).size > MAX_FILE) throw new Error('Experiment file exceeds 2 MiB');
    const bytes = new Uint8Array(MAX_FILE + 1); let length = 0;
    while (length < bytes.length) {
      const count = await file.read(bytes.subarray(length));
      if (count === null) break;
      length += count;
    }
    if (length > MAX_FILE) throw new Error('Experiment file exceeds 2 MiB');
    return new TextDecoder().decode(bytes.subarray(0, length));
  } finally { file.close(); }
}
async function inside(root: string, relative: string): Promise<string> {
  const path = await Deno.realPath(`${root}/${relative}`);
  if (!path.startsWith(`${root}/`)) throw new Error('Experiment entry escapes its session folder');
  return path;
}
export async function inspectSession(folder: string) {
  const root = await Deno.realPath(folder);
  const info = object(JSON.parse(await read(await inside(root, 'session.json'))));
  const budget = object(info.budget);
  if (typeof info.task !== 'string' || typeof info.metric !== 'string' ||
      !['maximize', 'minimize'].includes(String(info.direction)) ||
      !['idle', 'running', 'frozen', 'scored'].includes(String(info.status)) ||
      !['max_candidates', 'dev_trials', 'heldout_trials'].every(k => Number.isSafeInteger(budget[k]) && Number(budget[k]) > 0)) {
    throw new Error('Not a supported DimOS autoresearch session');
  }
  const candidates = [];
  for await (const entry of Deno.readDir(await inside(root, 'candidates'))) {
    if (!entry.isDirectory || !/^\d+$/.test(entry.name)) continue;
    if (candidates.length >= 1000) throw new Error('Session exceeds 1000 candidates');
    const dir = await inside(root, `candidates/${entry.name}`);
    const raw = JSON.parse(await read(await inside(root, `candidates/${entry.name}/results.json`)));
    if (!Array.isArray(raw) || raw.length > 1000) throw new Error('Invalid trial results');
    const trials = raw.map(value => {
      const row = object(value);
      if (!['dev', 'heldout'].includes(String(row.split)) || !Number.isSafeInteger(row.index) ||
          Number(row.index) < 0 || typeof row.score !== 'number' || !Number.isFinite(row.score)) throw new Error('Invalid trial measurement');
      return {split: row.split, index: row.index, score: row.score, note: String(row.note ?? ''), directory: row.directory, evidence: row.evidence};
    });
    const hypothesis = await read(await inside(root, `candidates/${entry.name}/hypothesis.md`));
    const dev = trials.filter(t => t.split === 'dev'), heldout = trials.filter(t => t.split === 'heldout');
    const mean = (rows: typeof trials) => rows.length ? rows.reduce((sum, r) => sum + r.score, 0) / rows.length : null;
    candidates.push({number: Number(entry.name), directory: dir, hypothesis, trials,
      dev: {count: dev.length, mean: mean(dev)}, heldout: {count: heldout.length, mean: mean(heldout)}});
  }
  candidates.sort((a, b) => a.number - b.number);
  const measured = candidates.filter(c => c.dev.mean !== null).sort((a, b) =>
    (info.direction === 'maximize' ? -1 : 1) * (a.dev.mean! - b.dev.mean!) || a.number - b.number);
  const notes = [];
  try {
    for await (const entry of Deno.readDir(await inside(root, 'library'))) {
      if (!entry.isFile || !entry.name.endsWith('.md')) continue;
      if (notes.length >= 100) break;
      notes.push({name: entry.name, text: await read(await inside(root, `library/${entry.name}`))});
    }
  } catch (error) { if (!(error instanceof Deno.errors.NotFound)) throw error; }
  // Settings may contain command arguments or credentials. They stay on disk; this view needs no executor.
  return {folder: root, task: info.task, metric: info.metric, direction: info.direction, status: info.status,
    budget, frozenCandidate: info.frozen_candidate ?? null, heldoutScore: info.heldout_score ?? null,
    bestDevelopmentCandidate: measured[0]?.number ?? null, candidates, notes, readAt: new Date().toISOString()};
}

export class Experiments {
  private registry: string;
  constructor(app: {dataDir?: string}) { this.registry = `${app.dataDir}/experiments.json`; }
  private async folders(): Promise<Record<string, string>> {
    try { return JSON.parse(await read(this.registry)); }
    catch (error) { if (error instanceof Deno.errors.NotFound) return {}; throw error; }
  }
  async handle(request: Request, parts: string[]): Promise<Response> {
    try {
      const folders = await this.folders();
      if (!parts.length && request.method === 'POST') {
        const body = await request.text();
        if (body.length > 4096) return json({error: 'Folder request too large'}, 413);
        const path = object(JSON.parse(body)).folder;
        if (typeof path !== 'string' || !path.startsWith('/')) return json({error: 'Enter an absolute session folder'}, 400);
        const session = await inspectSession(path);
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session.folder)));
        const id = [...hash.slice(0, 12)].map(v => v.toString(16).padStart(2, '0')).join('');
        if (!folders[id] && Object.keys(folders).length >= 100) return json({error: 'At most 100 registered sessions'}, 400);
        folders[id] = session.folder;
        const parent = this.registry.slice(0, this.registry.lastIndexOf('/'));
        await Deno.mkdir(parent, {recursive: true});
        await Deno.writeTextFile(`${this.registry}.tmp`, JSON.stringify(folders));
        await Deno.rename(`${this.registry}.tmp`, this.registry);
        return json({id, ...session});
      }
      if (request.method !== 'GET') return json({error: 'method not allowed'}, 405);
      if (!parts.length) return json({sessions: Object.entries(folders).map(([id, folder]) => ({id, folder}))});
      if (parts.length !== 1 || !folders[parts[0]]) return json({error: 'Unknown experiment'}, 404);
      return json({id: parts[0], ...await inspectSession(folders[parts[0]])});
    } catch (error) { return json({error: (error as Error).message}, 400); }
  }
}
