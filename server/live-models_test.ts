import { LiveModels } from './live-models.ts';

const check = (condition: boolean) => { if (!condition) throw new Error('assertion failed'); };

Deno.test('cold USD conversions run one at a time, cache hits bypass them and a failure releases the next', async () => {
  const folder = await Deno.makeTempDir();
  const gate = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
  const ids = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
  let active = 0, peak = 0, starts = 0;
  const models = new LiveModels(folder, async () => {
    starts++;
    peak = Math.max(peak, ++active);
    first.resolve();
    await gate.promise;
    active--;
    throw new Error('conversion failed');
  });
  const build = (id: string) => models.handle(
    new Request('http://localhost/api/live', {method: 'POST'}), [id, 'build']);
  try {
    for (const id of ids) await Deno.mkdir(`${folder}/${id}`);
    const cached = JSON.stringify({ready: true, frames: [], shapes: 0, cameraOnly: true});
    await Deno.writeTextFile(`${folder}/${ids[3]}/model.json`, cached);
    const cold = Promise.allSettled([ids[0], ids[1], ids[0], ids[2]].map(build));
    await first.promise;
    const warm = await (await build(ids[3])).json();
    check(warm.ready && warm.cameraOnly && warm.id === ids[3]);
    gate.resolve();
    const failures = await cold;
    check(failures.every(v => v.status === 'rejected' && v.reason.message === 'conversion failed'));
    check(starts === 3 && peak === 1 && active === 0);
    await Deno.writeTextFile(`${folder}/${ids[0]}/model.json`, cached);
    check((await (await build(ids[0])).json()).ready);
  } finally {
    gate.resolve();
    await Deno.remove(folder, {recursive: true});
  }
});
