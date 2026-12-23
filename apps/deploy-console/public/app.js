// The deploy console's page (D1086, D1094): fetches the server's JSON, renders it with render.js, and keeps it fresh.
// Every request is same-origin and carries the HttpOnly cookie the start link set. No inline script anywhere (CSP
// script-src 'self'): the buttons are handled by delegation below. The only requests that change anything are the
// Deploy box's, the Release box's steps, the contract's Build and Check, and (a console started with --sign) its
// Propose, Approve and Execute: a JSON POST with the console's token (start, COOP check, build, check, propose, approve,
// execute) or the run's (answer, stop), read from /api/deploy. The page never asks the server to plan a transaction:
// that happens on a press only. The Release panel is a GET (/api/release), read only.
import { answerFits, buildUnderWay, esc, renderContract, renderDeploy, renderHistory, renderLanded, renderRelease, renderReleasePanel, renderRun, runSectionTitle, tieTagPress } from './render.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const state = { env: params.get('env'), envs: [], landed: null, wrangler: null, wranglerBusy: false, wranglerError: '', contract: null, contractAt: 0, runs: null, log: null, deploy: null, deployError: '', releaseError: '', releasePanel: null, tagPress: null, sending: false, buildConfirm: false };

async function get(path) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
const q = (path, extra = {}) => `${path}?${new URLSearchParams({ env: state.env, ...extra })}`;

/** A deploy action: JSON, same origin, with its token in a header only this page can read it for. */
async function post(path, token, body) {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-deploy-console-token': token ?? '' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
}

/** A deploy or a contract step runs now (the page then reads every 2 s). */
const running = () => state.runs?.latest?.status === 'running' || state.runs?.upgrades?.[0]?.running === true || (state.deploy?.run && !state.deploy.run.done);

/** The record id of the run this console runs (its question is in the Deploy box). */
const here = () => state.deploy?.run?.recordId ?? null;

function paint() {
  $('landed').innerHTML = renderLanded(state.landed, state.wrangler, { busy: state.wranglerBusy, error: state.wranglerError });
  paintDeploy();
  $('run').innerHTML = renderRun(state.runs, { log: state.log, here: here() });
  $('run-title').textContent = runSectionTitle(state.runs);
  paintContract();
  $('history').innerHTML = renderHistory(state.runs);
}
function paintContract() {
  const c = state.contract;
  const chainNow = c && c.blockMs ? c.blockMs + (Date.now() - state.contractAt) : Date.now();
  // Keep open <details> open across the countdown's repaint.
  const open = [...$('contract').querySelectorAll('details')].map((d) => d.open);
  const typing = $('build-confirm-input');
  const typed = typing ? { value: typing.value, focus: document.activeElement === typing } : null;
  $('contract').innerHTML = renderContract(c, chainNow, { actions: contractActions() });
  const input = $('build-confirm-input');
  if (input && typed) {
    input.value = typed.value;
    if (typed.focus) input.focus();
  }
  fitBuild();
  [...$('contract').querySelectorAll('details')].forEach((d, i) => {
    if (open[i] !== undefined) d.open = open[i];
  });
}

/** Build and Check: offered once the deploy state is read; off while anything runs or a request is out. */
function contractActions() {
  const d = state.deploy;
  if (!d || d.error || !d.token) return null;
  const off = state.sending || Boolean(d.busy) || Boolean(d.elsewhere) || Boolean(d.contractElsewhere);
  return { off, elsewhere: Boolean(d.contractElsewhere), confirming: state.buildConfirm && !off, sign: d.sign === true, unsure: d.unsure === true };
}

/** Repaints a section without closing what the person opened. */
function keepOpen(id, html) {
  const el = $(id);
  const open = [...el.querySelectorAll('details')].map((d) => d.open);
  el.innerHTML = html;
  [...el.querySelectorAll('details')].forEach((d, i) => {
    if (open[i] !== undefined) d.open = open[i];
  });
}

async function loadLanded() {
  try {
    state.landed = await get(q('/api/landed'));
  } catch (e) {
    state.landed = { error: e.message };
  }
  keepOpen('landed', renderLanded(state.landed, state.wrangler, { busy: state.wranglerBusy, error: state.wranglerError }));
}
/** The Release panel: read only, refreshed with the builds (every minute). */
async function loadReleasePanel() {
  try {
    state.releasePanel = await get('/api/release');
    keepOpen('release-panel', renderReleasePanel(state.releasePanel));
  } catch (e) {
    state.releasePanel = { error: e.message };
    $('release-panel').innerHTML = renderReleasePanel(state.releasePanel);
  }
}
async function loadContract() {
  try {
    state.contract = await get(q('/api/contract'));
    state.contractAt = Date.now();
  } catch (e) {
    state.contract = { error: e.message };
  }
  paintContract();
  readAtDue();
}
async function loadRuns() {
  try {
    state.runs = await get(q('/api/runs'));
  } catch (e) {
    state.runs = { error: e.message };
  }
  keepOpen('run', renderRun(state.runs, { log: state.log, here: here() }));
  $('run-title').textContent = runSectionTitle(state.runs);
  keepOpen('history', renderHistory(state.runs));
}

/** Repaints the Deploy box, keeping what was typed for the same question, its focus, and the output scrolled to the end. */
function paintDeploy() {
  const input = $('confirm-input');
  const typed = input ? { question: input.dataset.question, value: input.value, focus: document.activeElement === input } : null;
  const out = $('deploy-lines');
  const atEnd = !out || out.scrollTop + out.clientHeight >= out.scrollHeight - 8;
  keepOpen('deploy', renderDeploy(state.deploy, { env: state.env, error: state.deployError, sending: state.sending }));
  const lines = $('deploy-lines');
  if (lines && atEnd) lines.scrollTop = lines.scrollHeight;
  paintContract();
  // The question is in the Deploy box, or the Release box for the SDK tag: one of them at most.
  paintRelease();
  const next = $('confirm-input');
  if (next && typed && typed.question === next.dataset.question) {
    next.value = typed.value;
    if (typed.focus) next.focus();
  }
  fitAnswer();
}
/** Repaints the Release box, keeping the output scrolled to the end. */
function paintRelease() {
  const out = $('release-lines');
  const atEnd = !out || out.scrollTop + out.clientHeight >= out.scrollHeight - 8;
  keepOpen('release', renderRelease(state.deploy, { error: state.releaseError, sending: state.sending, tagPress: state.tagPress }));
  const lines = $('release-lines');
  if (lines && atEnd) lines.scrollTop = lines.scrollHeight;
}
/** The Deploy box's button is on only when the answer typed fits the question. */
function fitAnswer() {
  const input = $('confirm-input');
  const b = document.querySelector('button[data-act="confirm"]');
  if (input && b) b.disabled = state.sending || !answerFits(input.value, input.dataset.code, input.dataset.env);
}
async function loadDeploy() {
  const was = state.deploy?.run;
  try {
    state.deploy = await get(q('/api/deploy'));
  } catch (e) {
    state.deploy = { error: e.message };
  }
  state.tagPress = tieTagPress(state.tagPress, state.deploy?.run);
  paintDeploy();
  // A run of this console just ended (a vote, an execute): the chain is read again at once.
  const now = state.deploy?.run;
  if (was && !was.done && now && now.id === was.id && now.done) void loadContract();
}
/** The chain is read once when the governance wait ends (not every second). */
let dueTimer = null;
let dueAt = 0;
function readAtDue() {
  const c = state.contract;
  const left = c?.pending && c.blockMs ? c.pending.readyAtMs - (c.blockMs + (Date.now() - state.contractAt)) : 0;
  if (!c?.pending || left <= 0 || dueAt === c.pending.readyAtMs) return;
  dueAt = c.pending.readyAtMs;
  if (dueTimer) clearTimeout(dueTimer);
  dueTimer = setTimeout(() => void loadContract(), left + 1000);
}
async function act(fn, where = 'deployError') {
  state.sending = true;
  state.deployError = '';
  state.releaseError = '';
  paintDeploy();
  try {
    await fn();
  } catch (e) {
    state[where] = e.message;
  }
  state.sending = false;
  await loadDeploy();
  void loadRuns();
}
const startRun = (b) => act(() => post('/api/deploy/start', state.deploy?.token, { env: state.env, kind: b.dataset.kind, ...(b.dataset.from ? { from: b.dataset.from } : {}) }));
/** The Release box's steps: the COOP check, the SDK tag (it asks before it pushes) and the tarballs. */
const RELEASE_PATHS = { coop: '/api/release/coop', 'sdk-tag': '/api/release/sdk-tag', tarballs: '/api/release/tarballs' };
const RELEASE_RUN_KINDS = ['coop-canary', 'sdk-tag', 'sdk-tarballs'];
const startRelease = (step) => {
  // The commit shown under the Tag button at the press, for the question to say if it changed.
  if (step === 'sdk-tag') state.tagPress = { commit: state.deploy?.sdk?.commit ?? null, before: state.deploy?.run?.id ?? null, run: null };
  return act(async () => {
    try {
      await post(RELEASE_PATHS[step], state.deploy?.token, { env: state.env });
    } catch (e) {
      // It started no run: a run there now is another page's.
      if (step === 'sdk-tag') state.tagPress = null;
      throw e;
    }
  }, 'releaseError');
};
const postContract = (step) => act(() => post(`/api/contract/${step}`, state.deploy?.token, { env: state.env }));
/** Propose, Approve, Execute (and Try again: the same press again, with a new plan and a new code). */
function startSign(b) {
  const step = b.dataset.step;
  if (step !== 'propose' && step !== 'approve' && step !== 'execute') return;
  const body = { env: state.env };
  if (step !== 'execute') body.member = b.dataset.member;
  if (step === 'approve') body.proposal = Number(b.dataset.proposal);
  return act(() => post(`/api/contract/${step}`, state.deploy?.token, body)).then(() => loadContract());
}
/** Build asks first while an upgrade is under way (the env name typed); Check never does. */
function startContract(b) {
  const step = b.dataset.step === 'check' ? 'check' : 'build';
  if (step === 'build' && buildUnderWay(state.contract)) {
    state.buildConfirm = true;
    paintContract();
    $('build-confirm-input')?.focus();
    return;
  }
  void postContract(step);
}
/** The confirm's Build is on only once the env name is typed. */
function fitBuild() {
  const input = $('build-confirm-input');
  const b = document.querySelector('button[data-act="build-confirm"]');
  if (input && b) b.disabled = state.sending || !answerFits(input.value, '', input.dataset.env);
}
function confirmBuild() {
  const input = $('build-confirm-input');
  if (!input || !answerFits(input.value, '', input.dataset.env)) return;
  state.buildConfirm = false;
  void postContract('build');
}
const answer = () => {
  const r = state.deploy?.run;
  const input = $('confirm-input');
  if (!r || !input) return;
  return act(() => post('/api/deploy/answer', r.token, { id: r.id, question: input.dataset.question, code: input.dataset.code || null, answer: input.value.trim() }), RELEASE_RUN_KINDS.includes(r.kind) ? 'releaseError' : 'deployError');
};
const stopRun = () => {
  const r = state.deploy?.run;
  if (r) return act(() => post('/api/deploy/stop', r.token, { id: r.id }), RELEASE_RUN_KINDS.includes(r.kind) ? 'releaseError' : 'deployError');
};

async function readWrangler() {
  state.wranglerBusy = true;
  state.wranglerError = '';
  keepOpen('landed', renderLanded(state.landed, state.wrangler, { busy: true }));
  try {
    state.wrangler = await get(q('/api/wrangler'));
  } catch (e) {
    state.wranglerError = e.message;
  }
  state.wranglerBusy = false;
  keepOpen('landed', renderLanded(state.landed, state.wrangler, { busy: false, error: state.wranglerError }));
}

async function showLog(run, log) {
  try {
    const r = await get(q('/api/log', { run, log }));
    state.log = { key: `${run}/${log}`, lines: r.lines };
  } catch (e) {
    state.log = { key: `${run}/${log}`, lines: [e.message] };
  }
  keepOpen('run', renderRun(state.runs, { log: state.log }));
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'copy') {
    navigator.clipboard?.writeText(b.dataset.text ?? '').then(() => {
      const was = b.textContent;
      b.textContent = 'Copied';
      setTimeout(() => (b.textContent = was), 1200);
    });
  } else if (act === 'wrangler') void readWrangler();
  else if (act === 'log') void showLog(b.dataset.run, b.dataset.log);
  else if (act === 'start') void startRun(b);
  else if (act === 'coop' || act === 'sdk-tag' || act === 'tarballs') void startRelease(act);
  else if (act === 'contract') startContract(b);
  else if (act === 'sign') void startSign(b);
  else if (act === 'build-confirm') confirmBuild();
  else if (act === 'build-cancel') {
    state.buildConfirm = false;
    paintContract();
  }
  else if (act === 'confirm') void answer();
  else if (act === 'stop-run') void stopRun();
});
document.addEventListener('input', (ev) => {
  if (ev.target?.id === 'confirm-input') fitAnswer();
  if (ev.target?.id === 'build-confirm-input') fitBuild();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target?.id === 'build-confirm-input') return confirmBuild();
  if (ev.key !== 'Enter' || ev.target?.id !== 'confirm-input') return;
  const b = document.querySelector('button[data-act="confirm"]');
  if (b && !b.disabled) void answer();
});

async function start() {
  try {
    state.envs = (await get('/api/envs')).envs;
  } catch (e) {
    document.querySelector('main').innerHTML = `<p class="jp-alert jp-alert-danger">${esc(e.message)}</p>`;
    return;
  }
  if (!state.envs.includes(state.env)) state.env = state.envs[0];
  const sel = $('env');
  sel.innerHTML = state.envs.map((e) => `<option${e === state.env ? ' selected' : ''}>${esc(e)}</option>`).join('');
  sel.hidden = state.envs.length < 2;
  $('env-name').textContent = state.env;
  $('env-name').hidden = !sel.hidden;
  sel.addEventListener('change', () => {
    location.search = `?env=${encodeURIComponent(sel.value)}`;
  });
  paint();
  await Promise.all([loadLanded(), loadContract(), loadRuns(), loadDeploy(), loadReleasePanel()]);
  // Fresh without a button: the run every 2 s while one runs (else every 15 s), the builds and the Release panel every minute, the chain
  // every 30 s, the countdown every second.
  let tick = 0;
  setInterval(() => {
    tick++;
    if (document.hidden) return;
    if (running() || tick % 15 === 0) {
      void loadRuns();
      void loadDeploy();
    }
    if (tick % 60 === 0) {
      void loadLanded();
      void loadReleasePanel();
    }
    if (tick % 30 === 0) void loadContract();
    else if (state.contract?.pending) paintContract();
  }, 1000);
}

void start();
