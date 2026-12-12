import { inspectSession, Experiments } from './experiments.ts';
const assert = (ok: boolean, message = 'assertion failed') => { if (!ok) throw new Error(message); };
async function fixture() {
  const root = await Deno.makeTempDir();
  await Deno.mkdir(`${root}/candidates/01`, {recursive:true});
  await Deno.writeTextFile(`${root}/session.json`, JSON.stringify({task:'test',metric:'success',direction:'maximize',status:'scored',budget:{max_candidates:2,dev_trials:1,heldout_trials:1},frozen_candidate:1,heldout_score:0,settings:{argv:['must never execute'],secret:'excluded'}}));
  await Deno.writeTextFile(`${root}/candidates/01/hypothesis.md`, 'Measured hypothesis');
  await Deno.writeTextFile(`${root}/candidates/01/results.json`, JSON.stringify([{split:'dev',index:0,score:1,note:'passed'},{split:'heldout',index:0,score:0,note:'failed'}]));
  return root;
}
Deno.test('distinguishes development from reserved scores and excludes executor settings', async () => {
  const root = await fixture();
  try {
    const result = await inspectSession(root);
    assert(result.candidates[0].dev.mean === 1 && result.candidates[0].heldout.mean === 0);
    assert(result.heldoutScore === 0 && result.frozenCandidate === 1);
    assert(!JSON.stringify(result).includes('must never execute') && !JSON.stringify(result).includes('excluded'));
    await Deno.writeTextFile(`${root}/candidates/01/results.json`, '[]');
    const latest = await inspectSession(root);
    assert(latest.candidates[0].dev.mean === null && latest.bestDevelopmentCandidate === null);
  } finally { await Deno.remove(root, {recursive:true}); }
});
Deno.test('rejects invalid scores instead of displaying them as measured results', async () => {
  const root = await fixture();
  try {
    await Deno.writeTextFile(`${root}/candidates/01/results.json`, JSON.stringify([{split:'dev',index:0,score:'1'}]));
    let rejected = false; try { await inspectSession(root); } catch { rejected = true; }
    assert(rejected);
  } finally { await Deno.remove(root, {recursive:true}); }
});
Deno.test('does not follow session entry symlinks outside the registered folder', async () => {
  const root = await fixture(), outside = await Deno.makeTempFile();
  try {
    await Deno.writeTextFile(outside, 'private');
    await Deno.remove(`${root}/candidates/01/hypothesis.md`);
    await Deno.symlink(outside, `${root}/candidates/01/hypothesis.md`);
    let message = ''; try { await inspectSession(root); } catch (error) { message = (error as Error).message; }
    assert(message.includes('escapes'));
  } finally { await Deno.remove(root, {recursive:true}); await Deno.remove(outside); }
});
Deno.test('registered inspection persists without writing into the experiment', async () => {
  const root = await fixture(), data = await Deno.makeTempDir();
  try {
    const before = await Deno.readTextFile(`${root}/session.json`);
    const server = new Experiments({dataDir:data});
    const response = await server.handle(new Request('http://localhost/api/experiments', {method:'POST',body:JSON.stringify({folder:root})}), []);
    assert(response.status === 200);
    const result = await response.json();
    const restarted = new Experiments({dataDir:data});
    const read = await restarted.handle(new Request('http://localhost/api/experiments/'+result.id), [result.id]);
    assert(read.status === 200);
    assert(await Deno.readTextFile(`${root}/session.json`) === before);
    const missing = await restarted.handle(new Request('http://localhost/api/experiments/missing'), ['missing']);
    assert(missing.status === 404);
  } finally { await Deno.remove(root, {recursive:true}); await Deno.remove(data, {recursive:true}); }
});
