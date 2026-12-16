// The deploy console's views (D1086): pure functions from the server's JSON to HTML strings, every value escaped.
// app.js fetches and calls them; test/render.test.ts calls them in Node. Wording is short on purpose: a verdict
// first, details one click away.

/** @param {unknown} v */
export const esc = (v) =>
  String(v ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');

/** A hash cut for the eye: the first `n` characters, or "abc…xyz" for a long base58 one. */
export function short(h, n = 8) {
  if (!h) return '';
  const s = String(h);
  if (/^[0-9a-f]+(-dirty)?$/u.test(s)) return s.slice(0, n) + (s.endsWith('-dirty') ? '-dirty' : '');
  return s.length > 10 ? `${s.slice(0, 4)}…${s.slice(-3)}` : s;
}

/** 4 min 12 s, 12 s, 2 h 3 min, 6 d 23 h. */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "15 Dec 14:02" in local time. */
export function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const badge = (kind, text) => `<span class="jp-badge${kind === 'neutral' ? '' : ` jp-badge-${kind}`}">${esc(text)}</span>`;
const copyBtn = (text, label = 'Copy') => `<button type="button" class="jp-btn jp-btn-secondary jp-btn-sm" data-act="copy" data-text="${esc(text)}">${esc(label)}</button>`;
const cmdLine = (c) => `<div class="cmd"><code>${esc(c)}</code>${copyBtn(c)}</div>`;
const mark = (ok) => (ok ? '<span class="yes" aria-label="yes">✓</span>' : '<span class="no" aria-label="no">–</span>');
const STATE_ICON = { done: '✓', now: '●', todo: '○', fail: '✕', skip: '–' };

/** A row of legs (steps of a run or an upgrade). */
export function legs(list) {
  return `<ol class="legs">${list.map((l) => `<li class="leg leg-${esc(l.state)}"><span>${STATE_ICON[l.state] ?? ''} ${esc(l.label)}</span>${l.note ? `<small>${esc(l.note)}</small>` : ''}</li>`).join('')}</ol>`;
}

// ---- Live now ----

/**
 * @param {any} l the landed read
 * @param {any} [w] the wrangler reads, or null before the button
 * @param {{busy?: boolean, error?: string}} [o]
 */
export function renderLanded(l, w, o = {}) {
  if (!l) return '<p class="muted">Reading…</p>';
  if (l.error) return `<div class="jp-alert jp-alert-danger">${esc(l.error)}</div>`;
  const n = l.pieces.length;
  const unread = l.pieces.filter((p) => p.problem).length;
  let big;
  let pill;
  if (l.state === 'same') {
    big = `All ${n} on <code>${esc(short(l.commit))}</code>`;
    pill = l.developAhead === 0 ? badge('success', 'Up to date') : l.developAhead ? badge('info', `${l.developAhead} new on develop`) : badge('success', 'One build');
  } else if (l.state === 'mixed') {
    const commits = new Set(l.pieces.filter((p) => p.build).map((p) => p.build.slice(0, 12)));
    big = `Mixed: ${commits.size} builds live`;
    pill = badge('warning', 'Mixed');
  } else {
    big = `${unread} of ${n} can't be read`;
    pill = badge('danger', "Can't read");
  }
  const tag = l.lastTag ? `Tag ${esc(l.lastTag.name)} (<code>${esc(short(l.lastTag.commit))}</code>)` : 'No deploy tag here';
  const you = l.here.head ? `You: <code>${esc(short(l.here.head))}</code>${l.here.branch ? ` (${esc(l.here.branch)})` : ''}${l.here.dirty ? ' with changes' : ''}` : '';
  const rows = l.pieces
    .map(
      (p) =>
        `<tr><td>${esc(p.name)}</td><td>${p.build ? `<code>${esc(p.build)}</code>` : `<span class="bad">${esc(p.problem ?? 'none')}</span>`}</td><td class="c">${mark(p.is.head)}</td><td class="c">${mark(p.is.develop)}</td><td class="c">${mark(p.is.tag)}</td></tr>`,
    )
    .join('');
  const wrows = w && !w.error ? [...w.pieces.map((p) => `<tr><td>${esc(p.name)}</td><td colspan="4">${p.build ? `<code>${esc(p.build)}</code>` : `<span class="bad">${esc(p.problem ?? 'none')}</span>`}</td></tr>`), ...w.databases.map((d) => `<tr><td>${esc(d.name)}</td><td colspan="4">${d.pending === null ? `<span class="bad">${esc(d.problem ?? "can't read")}</span>` : d.pending.length ? `<span class="warn">${d.pending.length} waiting: ${esc(d.pending.join(', '))}</span>` : 'Up to date'}</td></tr>`)].join('') : '';
  return `
    <div class="row"><div><div class="big">${big}</div><div class="sub">${tag}${you ? ` · ${you}` : ''}</div></div>${pill}</div>
    ${l.failures.length && l.state !== 'same' ? `<ul class="fails">${l.failures.slice(0, 6).map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
    <details><summary>Pieces</summary>
      <div class="jp-table-wrap"><table class="jp-table"><thead><tr><th>Piece</th><th>Build</th><th class="c">You</th><th class="c">develop</th><th class="c">Tag</th></tr></thead><tbody>${rows}${wrows}</tbody></table></div>
      <div class="actions"><button type="button" class="jp-btn jp-btn-secondary jp-btn-sm" data-act="wrangler"${o.busy ? ' disabled' : ''}>${o.busy ? 'Reading…' : `Read ${esc(l.viaWrangler.join(', ') || 'Workers')} and databases`}</button>
      <span class="muted">Uses your wrangler login. The same calls as deploy-check --d1.</span></div>
      ${o.error ? `<div class="jp-alert jp-alert-danger">${esc(o.error)}</div>` : ''}
      <p class="muted">Read ${esc(when(l.readAt))}. Refs as of your last git fetch.</p>
    </details>`;
}

// ---- The deploy run ----

const STATUS = {
  running: ['info', 'Running'],
  pass: ['success', 'Passed'],
  fail: ['danger', 'Failed'],
  refused: ['neutral', 'Refused'],
  stopped: ['neutral', 'Stopped'],
  'code-printed': ['neutral', 'Code printed'],
  error: ['danger', 'Error'],
  lost: ['warning', 'Ended without a word'],
};
export const statusBadge = (s) => badge(...(STATUS[s] ?? ['neutral', s]));

/**
 * @param {any} r the runs view
 * @param {{log?: {key: string, lines: string[]}|null}} [o]
 */
export function renderRun(r, o = {}) {
  if (!r) return '<p class="muted">Reading…</p>';
  if (r.error) return `<div class="jp-alert jp-alert-danger">${esc(r.error)}</div>`;
  const run = r.latest;
  if (!run) return '<p class="muted">No deploy recorded on this machine yet. Runs of <code>pnpm deploy:all</code> show here.</p>';
  const live = run.status === 'running';
  const head = run.head ? ` <code>${esc(short(run.head))}</code>` : '';
  const title = live ? `Deploying${head}` : run.status === 'pass' ? `Deployed${head}` : run.status === 'fail' ? `Stopped at ${esc(run.failedAt ?? '?')}` : run.status === 'code-printed' ? 'Plan shown, nothing changed' : run.status === 'refused' ? 'Refused, nothing changed' : run.status === 'stopped' ? 'Stopped, nothing changed' : run.status === 'lost' ? 'Ended without a word' : 'Error';
  const sub = `${esc(run.command)} · ${esc(when(run.startedAt))} · ${esc(duration(run.durationMs))}`;
  const waiting = live && run.waiting ? `<div class="jp-alert jp-alert-warning">Waiting for you in the terminal: ${run.waiting === 'confirm' ? 'type the code or the env name' : 'type the env name'}.</div>` : '';
  const now = live && run.current ? `<p class="sub">Now: ${esc(run.current.title)}</p>` : '';
  const showWorkers = run.steps.some((s) => s.kind === 'deploy');
  const workers = showWorkers ? `<div class="pieces">${run.workers.map((w) => `<div class="piece piece-${esc(w.state)}">${esc(w.id)}<span>${w.state === 'done' ? esc(duration(w.ms ?? 0)) : w.state === 'now' ? 'deploying…' : w.state === 'fail' ? 'failed' : ''}</span></div>`).join('')}</div>` : '';
  let what = '';
  if (run.status === 'fail' || run.status === 'lost' || run.status === 'error') {
    const failing = run.steps.find((s) => s.id === run.failedAt) ?? [...run.steps].reverse().find((s) => s.state === 'fail');
    const out = run.deployed.length ? `${esc(run.deployed.join(', '))} on <code>${esc(short(run.head))}</code>${run.partly ? `; ${esc(run.partly)} maybe partly` : ''}; the rest as before${run.rollback ? ` (<code>${esc(run.rollback)}</code>)` : ''}` : run.partly ? `${esc(run.partly)} maybe partly; the rest as before` : 'Nothing new';
    what = `<dl class="three">
      <dt>What stopped</dt><dd>${esc(run.why ?? (run.status === 'lost' ? 'the run ended without recording its end (closed terminal, crash)' : 'see the terminal'))}</dd>
      <dt>Live now</dt><dd>${out}</dd>
      <dt>Next</dt><dd>${run.resume ? cmdLine(run.resume) : 'See the terminal, or docs/operations.md "If it stops".'}</dd>
    </dl>
    ${failing?.log ? `<button type="button" class="jp-btn jp-btn-ghost jp-btn-sm" data-act="log" data-run="${esc(run.id)}" data-log="${esc(failing.log)}">Show log</button>` : ''}`;
  } else if (run.why && run.status !== 'pass') what = `<p class="sub">${esc(run.why)}</p>`;
  const logBox = o.log ? `<pre class="log">${esc(o.log.lines.join('\n'))}</pre>` : '';
  const steps = run.steps.length
    ? `<details><summary>All steps</summary><div class="jp-table-wrap"><table class="jp-table"><tbody>${run.steps.map((s) => `<tr><td>${STATE_ICON[s.state] ?? ''}</td><td>${esc(s.id)}</td><td class="muted">${esc(s.why ?? '')}</td><td class="num">${s.ms ? esc(duration(s.ms)) : ''}</td></tr>`).join('')}</tbody></table></div></details>`
    : '';
  return `
    <div class="row"><div><div class="big">${title}</div><div class="sub">${sub}</div></div>${statusBadge(run.status)}</div>
    ${waiting}${run.legs.length ? legs(run.legs) : ''}${now}${workers}${what}${logBox}${steps}`;
}

// ---- The contract ----

/** The upgrade's legs from where it stands (`chainNow`: the chain's time now, for the wait). */
export function upgradeLegs(c, chainNow) {
  const b = c.build;
  if (!b) return [];
  const prop = c.proposals.filter((p) => p.upgradeTo === b.codeHash).at(-1);
  const votes = prop ? prop.approvals.length : 0;
  const need = prop ? prop.needed : 2;
  const order = ['Built', 'Proposed', ...Array.from({ length: need }, (_, i) => `Approval ${i + 1}`), 'Wait', 'Execute', 'Verify'];
  const waited = b.from === 'pending' && c.pending && c.pending.readyAtMs <= chainNow;
  // How many legs are done: built; proposed; each approval; the wait; executed.
  const doneUpTo = b.from === 'prepared' ? 1 : b.from === 'proposal' ? 2 + votes : b.from === 'pending' ? 2 + need + (waited ? 1 : 0) : 2 + need + 2;
  return order.map((label, i) => {
    const state = i < doneUpTo ? 'done' : i === doneUpTo ? 'now' : 'todo';
    const note = label.startsWith('Approval') && prop && prop.approvals[i - 2] ? prop.approvals[i - 2] : label === 'Proposed' && prop ? `#${prop.id}` : undefined;
    return { key: label, label, state, ...(note ? { note } : {}) };
  });
}

/**
 * @param {any} c the contract view
 * @param {number} chainNow the chain's time now (ms): its block time plus the time since
 */
export function renderContract(c, chainNow) {
  if (!c) return '<p class="muted">Reading…</p>';
  if (c.error) return `<div class="jp-alert jp-alert-danger">${esc(c.error)}</div>`;
  if (c.problem) return `<p class="muted">${esc(c.problem)}</p>`;
  const liveLine = `Layout v${esc(c.live.layout ?? '?')} · code <code title="${esc(c.live.codeHash ?? '')}">${esc(short(c.live.codeHash))}</code>`;
  let big = 'No upgrade under way';
  let pill = badge('success', 'Settled');
  const b = c.build;
  if (b) {
    const prop = c.proposals.filter((p) => p.upgradeTo === b.codeHash).at(-1);
    if (b.from === 'prepared') {
      big = 'Upgrade built, not proposed';
      pill = badge('info', 'Propose next');
    } else if (b.from === 'proposal') {
      big = `Upgrade #${esc(prop?.id ?? '?')}: ${esc(prop?.approvals.length ?? 0)} of ${esc(prop?.needed ?? 2)} approvals`;
      pill = badge('info', (prop?.approvals.length ?? 0) ? 'Needs another person' : 'Needs approvals');
    } else if (b.from === 'pending') {
      const left = c.pending ? c.pending.readyAtMs - chainNow : 0;
      big = left > 0 ? `Approved: execute in ${esc(duration(left))}` : 'Approved: execute now';
      pill = badge(left > 0 ? 'warning' : 'info', left > 0 ? 'Waiting' : 'Execute next');
    } else {
      big = 'Upgraded: verify next';
      pill = badge('info', 'Verify next');
    }
  }
  const findings = c.findings.length ? `<div class="jp-alert jp-alert-danger"><ul>${c.findings.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : '';
  const next = c.next.length
    ? `<div class="next">${c.next.map((l) => (/^\s+corepack /u.test(l) ? cmdLine(l.trim()) : `<p>${esc(l)}</p>`)).join('')}</div>`
    : '';
  const props = c.proposals.length
    ? `<details${b ? '' : ' open'}><summary>Open proposals (${c.proposals.length})</summary><ul class="props">${c.proposals
        .map(
          (p) =>
            `<li><strong>#${esc(p.id)}</strong> ${esc(p.what)} <span class="muted">by ${esc(p.proposer)} · ${esc(p.approvals.length)} of ${esc(p.needed)}${p.approvals.length ? ` (${esc(p.approvals.join(', '))})` : ''}${p.rejections.length ? ` · rejected by ${esc(p.rejections.join(', '))}` : ''}${p.openUntilMs ? ` · open ${esc(duration(p.openUntilMs - chainNow))}` : ''}</span></li>`,
        )
        .join('')}</ul></details>`
    : '<p class="muted">No open council proposals.</p>';
  const source = c.source
    ? `<div class="sub">${c.source.blocked ? `<p class="warn">The next deploy:all on ${esc(c.source.at)} would refuse: the contract changed and is not verified.</p>` : ''}<details><summary>Contract and the next deploy</summary><p class="muted">${esc(c.source.at)}: ${esc(c.source.line)}</p></details></div>`
    : '';
  return `
    <div class="row"><div><div class="big">${big}</div><div class="sub">${liveLine}</div></div>${pill}</div>
    ${findings}${b ? legs(upgradeLegs(c, chainNow)) : ''}${next}${props}${source}
    <p class="muted">Council: ${esc(c.members.join(', '))} (${esc(c.dao ?? '')}). One vote per person.</p>`;
}

// ---- History ----

/** @param {any} r runs view */
export function renderHistory(r) {
  if (!r) return '<p class="muted">Reading…</p>';
  if (r.error) return `<div class="jp-alert jp-alert-danger">${esc(r.error)}</div>`;
  if (!r.history.length) return '<p class="muted">No deploys here yet.</p>';
  const rows = r.history
    .map((h) => {
      const t = h.tag;
      const run = h.run;
      const what = [run ? esc(run.command) : 'tag', t ? esc(t.name) : '', t?.prs !== null && t?.prs !== undefined ? `${esc(t.prs)} PR${t.prs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      const status = run ? `${statusBadge(run.status)}${run.failedAt && run.status !== 'pass' ? ` <span class="muted">at ${esc(run.failedAt)}</span>` : ''}` : badge('success', 'Tagged');
      return `<tr><td>${esc(when(h.at))}</td><td>${what}</td><td>${status}</td><td class="num">${run ? esc(duration(run.durationMs)) : ''}</td></tr>`;
    })
    .join('');
  return `<div class="jp-table-wrap"><table class="jp-table"><tbody>${rows}</tbody></table></div>
    ${r.unreadable ? `<p class="muted">${esc(r.unreadable)} record(s) could not be read.</p>` : ''}
    <p class="muted">Runs from this machine (.secrets/&lt;env&gt;/runs/); tags from git.</p>`;
}
