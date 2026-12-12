// An inspection view of DimOS autoresearch sessions; no execution or robot commands.
import {SIZE} from '../ui/holo.js';
import {Rect} from '../ui/rect.js';
import {gateway} from '../data/gateway.js';

const score = value => value == null ? 'unmeasured' : Number(value).toFixed(3);

export function experimentView(panel) {
  const state = {sessions: [], id: null, folder: '', data: null, candidate: null, trial: null, busy: false, error: '', last: 0, closed: false};
  async function load(id = state.id, register = false) {
    if (state.busy || state.closed) return;
    state.busy = true; state.error = ''; panel.invalidate();
    try {
      if (register) {
        const data = await gateway.experiments.add(state.folder.trim());
        state.id = data.id; state.data = data; state.folder = ''; state.candidate = null; state.trial = null;
      }
      state.sessions = (await gateway.experiments.list()).sessions;
      if (!register) {
        const selected = id || state.sessions[0]?.id;
        if (selected) {
          if (selected !== state.id) { state.candidate = null; state.trial = null; }
          state.data = await gateway.experiments.get(selected); state.id = selected;
        }
      }
      if (state.data && state.candidate == null) state.candidate = state.data.frozenCandidate ?? state.data.bestDevelopmentCandidate ?? state.data.candidates[0]?.number;
    } catch (error) { state.error = error.message; }
    finally { state.busy = false; state.last = Date.now(); if (!state.closed) panel.invalidate(); }
  }
  function draw(ui, content) {
    const add = content.cutTop(42, 8), button = add.cutRight(86, 8), refresh = add.cutRight(42, 8);
    ui.field(add, state.folder, {id: 'experiment-folder', placeholder: 'Absolute autoresearch session folder', family: 'mono', onInput: value => { state.folder = value; }, onSubmit: () => load(null, true)});
    ui.button(button, 'OPEN', () => load(null, true), {id: 'experiment-add', enabled: !!state.folder.trim() && !state.busy, size: SIZE.xs});
    ui.button(refresh, '', () => load(), {id: 'experiment-refresh', icon: 'refresh', enabled: !state.busy});
    if (state.error) ui.wrap(state.error, content.cutTop(54, 6), {size: SIZE.xs, color: ui.tone('danger'), maxLines: 3});
    ui.scroll(content, 'experiment-detail', inner => {
      let y = inner.y;
      const line = (value, tone = 'muted', lines = 3) => { y += ui.wrap(String(value), new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, family: 'mono', color: ui.tone(tone), maxLines: lines}) + 9; };
      for (const session of state.sessions) {
        const row = new Rect(inner.x, y, inner.w, 36);
        ui.row(row, {id: `experiment:${session.id}`, selected: session.id === state.id, onClick: () => load(session.id)});
        ui.text(session.folder, row.x + 8, row.cy, {size: SIZE.xs, family: 'mono', max: row.w - 16}); y += 38;
      }
      const data = state.data;
      if (!data) { line(state.busy ? 'Reading experiments…' : 'Open an existing DimOS autoresearch session. This view only reads evidence; it does not run candidates.'); return y - inner.y; }
      y += 10;
      line(data.task, 'fg', 5);
      line(`${data.status.toUpperCase()} · ${data.candidates.length}/${data.budget.max_candidates} candidate slots used · dev ${data.budget.dev_trials} / heldout ${data.budget.heldout_trials} trials per candidate`, 'primary');
      line(`${data.metric} (${data.direction}) · frozen #${data.frozenCandidate ?? 'none'} · heldout mean ${score(data.heldoutScore)}`);
      line(`Best measured development candidate #${data.bestDevelopmentCandidate ?? 'none'}. Unmeasured exploration is not scored as a failure.`, 'muted');
      line('Scores describe this experiment’s declared metric and conditions, not deployment readiness. Live controls and recorded trial evidence are separate.', 'warn');
      ui.heading(new Rect(inner.x, y, inner.w, 30), 'CANDIDATES', 'Select to inspect hypothesis and trials'); y += 34;
      const ordered = [...data.candidates].sort((a, b) => Number(b.number === data.frozenCandidate) - Number(a.number === data.frozenCandidate) || Number(b.number === data.bestDevelopmentCandidate) - Number(a.number === data.bestDevelopmentCandidate) || a.number - b.number);
      for (const candidate of ordered) {
        const row = new Rect(inner.x, y, inner.w, 38);
        ui.row(row, {id: `candidate:${candidate.number}`, selected: candidate.number === state.candidate, onClick: () => { state.candidate = candidate.number; state.trial = null; }});
        ui.text(`#${candidate.number}${candidate.number === data.frozenCandidate ? ' FROZEN' : ''} · dev ${score(candidate.dev.mean)} (${candidate.dev.count}) · heldout ${score(candidate.heldout.mean)} (${candidate.heldout.count})`, row.x + 8, row.cy, {size: SIZE.xs, family: 'mono', max: row.w - 16}); y += 40;
      }
      const selected = data.candidates.find(c => c.number === state.candidate);
      if (selected) {
        y += 12; line(`CANDIDATE #${selected.number}`, 'primary'); line(selected.hypothesis, 'fg', 12);
        for (const trial of selected.trials) {
          const key = `${trial.split}:${trial.index}`, row = new Rect(inner.x, y, inner.w, 44);
          ui.row(row, {id: `trial:${key}`, selected: key === state.trial, onClick: () => { state.trial = state.trial === key ? null : key; }});
          ui.text(`${trial.split} ${trial.index} · ${score(trial.score)} · ${trial.note}`, row.x + 8, row.cy, {size: SIZE.xs, family: 'mono', max: row.w - 16}); y += 46;
          if (state.trial === key) {
            line(trial.directory || 'No trial folder');
            const evidence = structuredClone(trial.evidence || {});
            // Some evaluators keep their domain report as a JSON final answer. Preserve it as data.
            if (typeof evidence.result?.final_answer === 'string') {
              try { evidence.result.final_answer = JSON.parse(evidence.result.final_answer); } catch { /* ordinary text */ }
            }
            const lines = JSON.stringify(evidence, null, 2).split('\n');
            for (const value of lines.slice(0, 250)) line(value, 'fg', 5);
            if (lines.length > 250) line('Evidence preview limited to 250 lines; the complete result remains in the trial folder.', 'warn');
          }
        }
        if (!selected.trials.length) line('No formal measurements for this candidate. See the session notes for exploratory evidence.');
      }
      for (const note of data.notes) { y += 14; line(note.name, 'primary'); line(note.text, 'muted', 40); }
      line(`Read ${new Date(data.readAt).toLocaleTimeString()} · session files remain unchanged`);
      return y - inner.y;
    });
  }
  return {draw, hasData: () => !!state.data, snapshot: () => state.data ? structuredClone(state.data) : null,
    refresh: () => { if (Date.now() - state.last >= 5000) load(); }, close: () => { state.closed = true; }};
}
