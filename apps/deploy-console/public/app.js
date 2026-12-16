// The deploy console's page (D1086): fetches the server's read-only JSON, renders it with render.js, and keeps it
// fresh. Every request is a same-origin GET carrying the HttpOnly cookie the start link set. No inline script anywhere
// (CSP script-src 'self'): the buttons are handled by delegation below. Nothing here changes anything.
import { esc, renderContract, renderHistory, renderLanded, renderRun } from './render.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const state = { env: params.get('env'), envs: [], landed: null, wrangler: null, wranglerBusy: false, wranglerError: '', contract: null, contractAt: 0, runs: null, log: null };

async function get(path) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
const q = (path, extra = {}) => `${path}?${new URLSearchParams({ env: state.env, ...extra })}`;

/** A deploy or a contract step runs now (the page then reads every 2 s). */
const running = () => state.runs?.latest?.status === 'running' || state.runs?.upgrades?.[0]?.running === true;

function paint() {
  $('landed').innerHTML = renderLanded(state.landed, state.wrangler, { busy: state.wranglerBusy, error: state.wranglerError });
  $('run').innerHTML = renderRun(state.runs, { log: state.log });
  $('run-title').textContent = running() ? 'Deploy in progress' : 'Last deploy';
  paintContract();
  $('history').innerHTML = renderHistory(state.runs);
}
function paintContract() {
  const c = state.contract;
  const chainNow = c && c.blockMs ? c.blockMs + (Date.now() - state.contractAt) : Date.now();
  // Keep open <details> open across the countdown's repaint.
  const open = [...$('contract').querySelectorAll('details')].map((d) => d.open);
  $('contract').innerHTML = renderContract(c, chainNow);
  [...$('contract').querySelectorAll('details')].forEach((d, i) => {
    if (open[i] !== undefined) d.open = open[i];
  });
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
async function loadContract() {
  try {
    state.contract = await get(q('/api/contract'));
    state.contractAt = Date.now();
  } catch (e) {
    state.contract = { error: e.message };
  }
  paintContract();
}
async function loadRuns() {
  try {
    state.runs = await get(q('/api/runs'));
  } catch (e) {
    state.runs = { error: e.message };
  }
  keepOpen('run', renderRun(state.runs, { log: state.log }));
  $('run-title').textContent = running() ? 'Deploy in progress' : 'Last deploy';
  keepOpen('history', renderHistory(state.runs));
}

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
  await Promise.all([loadLanded(), loadContract(), loadRuns()]);
  // Fresh without a button: the run every 2 s while one runs (else every 15 s), the builds every minute, the chain
  // every 30 s, the countdown every second.
  let tick = 0;
  setInterval(() => {
    tick++;
    if (document.hidden) return;
    if (running() || tick % 15 === 0) void loadRuns();
    if (tick % 60 === 0) void loadLanded();
    if (tick % 30 === 0) void loadContract();
    else if (state.contract?.pending) paintContract();
  }, 1000);
}

void start();
