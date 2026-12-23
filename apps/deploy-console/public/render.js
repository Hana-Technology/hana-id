// The deploy console's views (D1086, D1094): pure functions from the server's JSON to HTML strings, every value escaped.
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

/** The run's headline: what it is doing, or how it ended, in the command's own words. */
function runTitle(run) {
  const head = run.head ? ` <code>${esc(short(run.head))}</code>` : '';
  const c = run.command;
  if (run.status === 'running') return c === 'deploy:migrate' ? 'Changing the databases' : c === 'deploy:prepare' ? 'Preparing (reads only)' : `Deploying${head}`;
  if (run.status === 'pass') return c === 'deploy:migrate' ? (run.deployed.length ? 'Database changes applied' : 'No database change waiting') : c === 'deploy:prepare' ? 'Prepared, nothing changed' : `Deployed${head}`;
  if (run.status === 'fail') return `Stopped at ${esc(run.failedAt ?? '?')}`;
  if (run.status === 'code-printed') return 'Plan shown, nothing changed';
  if (run.status === 'refused') return 'Refused, nothing changed';
  if (run.status === 'stopped') return 'Stopped, nothing changed';
  if (run.status === 'lost') return 'Ended without a word';
  return 'Error';
}

/** deploy:migrate's step ids name the database: apply-api is the api database. */
const dbName = (id) => String(id).replace(/^apply-/u, '');

const STEP_NAMES = { 'contract:prepare': 'Prepare', 'contract:propose': 'Propose', 'contract:approve': 'Approve', 'contract:execute': 'Execute', 'contract:verify': 'Verify' };

/**
 * A contract upgrade's steps run on this machine (D1093), linked by the build and the council's proposal.
 * @param {any} u the upgrade view
 */
export function renderUpgrade(u) {
  if (!u) return '';
  const last = u.steps.at(-1);
  const title = u.proposal !== null ? `Upgrade #${esc(u.proposal)}` : u.codeHash ? `Upgrade to <code>${esc(short(u.codeHash))}</code>` : 'Contract step';
  const now = u.running ? u.steps.find((s) => s.status === 'running') : null;
  const what = now ? `Now: ${esc(STEP_NAMES[now.command] ?? now.command)}${now.member ? ` by ${esc(now.member)}` : ''}` : last ? `Last: ${esc(STEP_NAMES[last.command] ?? last.command)}${last.member ? ` by ${esc(last.member)}` : ''} · ${esc(when(last.startedAt))}` : '';
  const sub = [u.codeHash ? `code <code title="${esc(u.codeHash)}">${esc(short(u.codeHash))}</code>` : '', u.layout !== null ? `layout v${esc(u.layout)}` : '', what].filter(Boolean).join(' · ');
  const waiting = u.running && u.waiting ? '<div class="jp-alert jp-alert-warning">Waiting for you in the terminal: type the env name.</div>' : '';
  const why = !u.running && last?.why && u.status !== 'pass' ? `<p class="sub">${esc(last.why)}</p>` : '';
  return `<div class="upgrade">
    <h3>Contract upgrade</h3>
    <div class="row"><div><div class="big">${title}</div><div class="sub">${sub}</div></div>${statusBadge(u.status)}</div>
    ${waiting}${legs(u.legs)}${why}
    <p class="muted">Steps run on this machine. Contract (below) shows every vote, from the chain.</p>
  </div>`;
}

/**
 * The Deploy section's title: what runs now, by name, or "Last deploy".
 * @param {any} r the runs view
 */
export function runSectionTitle(r) {
  const run = r?.latest;
  if (run?.status === 'running') return run.command === 'deploy:all' || run.command === 'deploy:env' ? 'Deploy in progress' : `Running: ${run.command}`;
  const step = r?.upgrades?.[0]?.running ? r.upgrades[0].steps.find((s) => s.status === 'running') : null;
  if (step) return `Running: ${step.command}`;
  return 'Last deploy';
}

/**
 * @param {any} r the runs view
 * @param {{log?: {key: string, lines: string[]}|null, here?: string|null}} [o] here: the record id of the run the
 *   console itself runs (its question is asked in the Deploy box, not the terminal)
 */
export function renderRun(r, o = {}) {
  if (!r) return '<p class="muted">Reading…</p>';
  if (r.error) return `<div class="jp-alert jp-alert-danger">${esc(r.error)}</div>`;
  const run = r.latest;
  const upgrade = renderUpgrade(r.upgrades?.[0]);
  if (!run) return `<p class="muted">No deploy recorded on this machine yet. Runs of <code>pnpm deploy:all</code> show here.</p>${upgrade}`;
  const live = run.status === 'running';
  const title = runTitle(run);
  const sub = `${esc(run.command)} · ${esc(when(run.startedAt))} · ${esc(duration(run.durationMs))}`;
  const waiting = live && run.waiting && run.id !== o.here ? `<div class="jp-alert jp-alert-warning">Waiting for you in the terminal: ${run.waiting === 'confirm' ? 'type the code or the env name' : 'type the env name'}.</div>` : '';
  const now = live && run.current ? `<p class="sub">Now: ${esc(run.current.title)}</p>` : '';
  const showWorkers = run.steps.some((s) => s.kind === 'deploy');
  const workers = showWorkers ? `<div class="pieces">${run.workers.map((w) => `<div class="piece piece-${esc(w.state)}">${esc(w.id)}<span>${w.state === 'done' ? esc(duration(w.ms ?? 0)) : w.state === 'now' ? 'deploying…' : w.state === 'fail' ? 'failed' : ''}</span></div>`).join('')}</div>` : '';
  let what = '';
  const migrate = run.command === 'deploy:migrate';
  if (run.status === 'fail' || run.status === 'lost' || run.status === 'error') {
    const failing = run.steps.find((s) => s.id === run.failedAt) ?? [...run.steps].reverse().find((s) => s.state === 'fail');
    const out = migrate
      ? `${run.deployed.length ? esc(run.deployed.map(dbName).join(', ')) : 'No database'}${run.partly ? `; ${esc(dbName(run.partly))} maybe partly` : ''}. The restore commands are in the terminal.`
      : run.deployed.length ? `${esc(run.deployed.join(', '))} on <code>${esc(short(run.head))}</code>${run.partly ? `; ${esc(run.partly)} maybe partly` : ''}; the rest as before${run.rollback ? ` (<code>${esc(run.rollback)}</code>)` : ''}` : run.partly ? `${esc(run.partly)} maybe partly; the rest as before` : 'Nothing new';
    what = `<dl class="three">
      <dt>What stopped</dt><dd>${esc(run.why ?? (run.status === 'lost' ? 'the run ended without recording its end (closed terminal, crash)' : 'see the terminal'))}${run.stop ? ` ${esc(run.stop.reason)}.` : ''}</dd>
      <dt>${migrate ? 'Changed' : 'Live now'}</dt><dd>${out}</dd>
      <dt>Next</dt><dd>${run.stop && run.resume ? `Finish in your terminal, where wrangler asks:${cmdLine(run.resume)}` : run.resume ? cmdLine(run.resume) : 'See the terminal, or docs/operations.md "If it stops".'}</dd>
    </dl>
    ${failing?.log ? `<button type="button" class="jp-btn jp-btn-ghost jp-btn-sm" data-act="log" data-run="${esc(run.id)}" data-log="${esc(failing.log)}">Show log</button>` : ''}`;
  } else if (run.why && run.status !== 'pass') what = `<p class="sub">${esc(run.why)}</p>`;
  const logBox = o.log ? `<pre class="log">${esc(o.log.lines.join('\n'))}</pre>` : '';
  const steps = run.steps.length
    ? `<details><summary>All steps</summary><div class="jp-table-wrap"><table class="jp-table"><tbody>${run.steps.map((s) => `<tr><td>${STATE_ICON[s.state] ?? ''}</td><td>${esc(s.id)}</td><td class="muted">${esc(s.why ?? '')}</td><td class="num">${s.ms ? esc(duration(s.ms)) : ''}</td></tr>`).join('')}</tbody></table></div></details>`
    : '';
  return `
    <div class="row"><div><div class="big">${title}</div><div class="sub">${sub}</div></div>${statusBadge(run.status)}</div>
    ${waiting}${run.legs.length ? legs(run.legs) : ''}${now}${workers}${what}${logBox}${steps}${upgrade}`;
}

// ---- The Deploy button ----

const KIND_TITLE = { deploy: 'Deploying', checks: 'Running the checks', 'contract-prepare': 'Building', 'contract-verify': 'Checking', 'contract-propose': 'Propose', 'contract-approve': 'Approve', 'contract-execute': 'Execute' };
/** Build and Check: the contract's runs in the same slot. */
const CONTRACT_KIND = { 'contract-prepare': 'Build', 'contract-verify': 'Check' };
/** Propose, Approve and Execute: the runs that sign (a console started with --sign). */
export const SIGN_STEP = { 'contract-propose': 'propose', 'contract-approve': 'approve', 'contract-execute': 'execute' };
/** How a signing step's send ended. */
export const SEND_LINE = { sent: 'Sent.', 'not-sent': 'Not sent.', unsure: 'Not sure yet. Checking…' };

/** A council member's short name: council-b for hana-id-council-b-dev1.testnet (else the whole account). */
export function memberShort(a) {
  const m = /^(?:[a-z0-9]+-)*?(council-[a-z0-9]+)(?:-[a-z0-9]+)*\./u.exec(String(a ?? ''));
  return m ? m[1] : String(a ?? '');
}
/** A time on the chain's clock, as the hour, minute and second. */
export const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
/** A signing run's title: its button. */
const signTitle = (r) => (r.kind === 'contract-approve' ? `Approve as ${esc(memberShort(r.input?.member))}` : r.kind === 'contract-propose' ? `Propose as ${esc(memberShort(r.input?.member))}` : 'Execute');

/** Why a contract step ended badly: its last REFUSED or FAILED line, or its error. */
function stepReason(r) {
  const line = [...r.lines].reverse().find((l) => /^(REFUSED|FAILED): /u.test(l));
  return line ? line.replace(/^(REFUSED|FAILED): /u, '') : r.error ?? '';
}

/** How a run of this console ended, in one line; a signing step's with Try again when the env is not waiting on a check. */
function endedLine(r, d) {
  if (SIGN_STEP[r.kind]) {
    const why = r.exit === 0 ? '' : stepReason(r);
    const again = d?.sign && !d.unsure && r.exit !== 0 && r.send === 'not-sent' && !d.busy
      ? `<div class="actions"><button type="button" class="jp-btn jp-btn-secondary" data-act="sign" data-step="${SIGN_STEP[r.kind]}"${r.input?.member ? ` data-member="${esc(r.input.member)}"` : ''}${r.input?.proposal !== undefined ? ` data-proposal="${esc(r.input.proposal)}"` : ''}>Try again</button></div>`
      : '';
    return `<p class="sub">${signTitle(r)}: ${esc(SEND_LINE[r.send] ?? '')}${why ? ` ${esc(why)}` : ''}</p>${again}`;
  }
  const c = CONTRACT_KIND[r.kind];
  if (c) {
    if (r.exit === 0) return `<p class="sub">${c === 'Check' ? 'Check passed.' : 'Built.'}</p>`;
    const why = stepReason(r);
    return `<p class="sub">${c} failed${why ? `: ${esc(why)}` : '.'}</p>`;
  }
  return `<p class="sub">${r.exit === 0 ? 'Finished.' : 'Stopped. What happened is under Last deploy.'}${r.error ? ` ${esc(r.error)}` : ''}</p>`;
}

/**
 * The Deploy box: the buttons, or the run the console runs now (its question and its text), or the last one's end.
 * @param {any} d the deploy state (/api/deploy)
 * @param {{env?: string, error?: string, sending?: boolean}} [o]
 */
export function renderDeploy(d, o = {}) {
  if (!d) return '<p class="muted">Reading…</p>';
  if (d.error) return `<div class="jp-alert jp-alert-danger">${esc(d.error)}</div>`;
  // The COOP check shows in the Release box; here it only makes the console busy.
  const r = d.run && !isReleaseKind(d.run.kind) ? d.run : null;
  const err = o.error ? `<div class="jp-alert jp-alert-danger">${esc(o.error)}</div>` : '';
  const lines = (open) => (r && r.lines.length ? `<details${open ? ' open' : ''}><summary>${r.done ? 'Output of the last run here' : 'Output'}</summary><pre class="log" id="deploy-lines">${esc(r.lines.join('\n'))}</pre></details>` : '');
  if (r && !r.done) {
    const title = r.kind === 'resume' ? `Resuming from ${esc(r.from)}` : SIGN_STEP[r.kind] ? signTitle(r) : KIND_TITLE[r.kind] ?? 'Deploying';
    const q = r.question;
    const ask = q?.sign
      ? signQuestion(q, o)
      : q
      ? `<div class="jp-alert jp-alert-warning confirm">
          <p>${q.code ? `Read the plan below, then type <code>${esc(q.code)}</code> or <code>${esc(q.env)}</code> to deploy.` : `Type <code>${esc(q.env)}</code> to go on.`}</p>
          <div class="actions"><input id="confirm-input" class="jp-input" autocomplete="off" spellcheck="false" aria-label="Your answer" data-question="${esc(q.id)}" data-code="${esc(q.code ?? '')}" data-env="${esc(q.env)}">
          <button type="button" class="jp-btn jp-btn-primary" data-act="confirm" disabled>${q.code ? 'Deploy' : 'Go on'}</button>
          <button type="button" class="jp-btn jp-btn-secondary" data-act="stop-run"${o.sending ? ' disabled' : ''}>Stop</button></div>
        </div>`
      : '';
    const stop = !q && r.stoppable ? `<div class="actions"><button type="button" class="jp-btn jp-btn-secondary" data-act="stop-run"${o.sending ? ' disabled' : ''}>Stop</button></div>` : '';
    return `<div class="row"><div><div class="big">${title}</div><div class="sub">${esc(when(r.startedAt))} · from this page</div></div>${statusBadge('running')}</div>${err}${ask}${stop}${lines(true)}`;
  }
  const busy = d.busy ? `<p class="muted">The console is busy on ${esc(d.busy)}.</p>` : d.elsewhere ? '<p class="muted">A deploy is running in a terminal.</p>' : '';
  const off = busy || o.sending ? ' disabled' : '';
  const buttons = `<div class="actions">
      <button type="button" class="jp-btn jp-btn-primary" data-act="start" data-kind="deploy"${off}>Deploy</button>
      ${d.next?.resume ? `<button type="button" class="jp-btn jp-btn-secondary" data-act="start" data-kind="resume" data-from="${esc(d.next.resume)}"${off}>Resume from ${esc(d.next.resume)}</button>` : ''}
      ${d.next?.checks ? `<button type="button" class="jp-btn jp-btn-secondary" data-act="start" data-kind="checks"${off}>Run the checks again</button>` : ''}
    </div>`;
  const ended = r ? endedLine(r, d) : '';
  const lost = d.next?.lost ? lostNote(d.next.lost, Boolean(d.next.resume)) : '';
  return `${busy}${err}${buttons}${lost}
    <p class="muted">The same steps as <code>pnpm deploy:all ${esc(o.env ?? '<env>')}</code>. If wrangler has a question, the step stops and you finish it in your terminal.</p>
    ${ended}${lines(false)}`;
}

// ---- Release: the COOP check, the SDK tag, the tarballs ----

/** The release steps' run kinds (src/release.ts RELEASE_KINDS). */
const RELEASE_KINDS = ['coop-canary', 'sdk-tag', 'sdk-tarballs'];
const isReleaseKind = (k) => RELEASE_KINDS.includes(k);

/** The COOP check's result line by its exit code (src/release.ts COOP_RESULT, COOP_EXIT): the canary's 0, 1, 2, then the console's. */
export const COOP_RESULT = {
  0: 'COOP check passed.',
  1: "COOP check found a problem. Don't release.",
  2: "COOP check couldn't finish. Run it again.",
  124: 'COOP check took over 5 minutes: stopped.',
  130: 'COOP check stopped.',
};
export const coopResult = (exit) => COOP_RESULT[exit] ?? "COOP check didn't run.";
/** The same by the run's outcome (src/release.ts COOP_EXIT's keys). */
const OUTCOME_EXIT = { pass: 0, finding: 1, inconclusive: 2, failed: 3, timeout: 124, stopped: 130 };
const COOP_ALERT = { 0: 'success', 1: 'danger' };
/** Why a pass was not noted (src/release.ts NOT_NOTED). */
const NOT_NOTED = {
  dirty: 'Not noted: the checkout has changes. Commit or stash, then run it again.',
  moved: 'Not noted: HEAD moved while it ran. Run it again.',
  write: 'Not noted: coop-passed.json could not be written.',
};

/** A COOP check's result line, from its structured result (else its exit code). */
export function coopResultLine(r) {
  const res = r.result;
  if (!res) return { exit: r.exit, text: coopResult(r.exit) };
  const exit = OUTCOME_EXIT[res.outcome] ?? r.exit;
  const extra = res.noted ? `Noted for ${short(res.noted, 12)}.` : res.notNoted ? (NOT_NOTED[res.notNoted] ?? '') : '';
  return { exit, text: [coopResult(exit), extra, res.cleared ? 'The earlier pass is removed.' : ''].filter(Boolean).join(' ') };
}

/** A size in bytes, as a person reads it. */
const size = (n) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

/** The tarballs and their sums (src/sdk-release.ts TarballFile), with the folder they are in. */
function tarballTable(folder, files) {
  if (!folder || !files || !files.length) return '';
  const rows = files.map((f) => `<tr><td><code>${esc(f.name)}</code></td><td>${esc(size(f.size))}</td><td><code class="sum">${esc(f.sha256)}</code></td></tr>`).join('');
  return `<p class="sub">Folder: <code>${esc(folder)}</code> <button type="button" class="jp-btn jp-btn-secondary" data-act="copy" data-text="${esc(folder)}">Copy</button></p>
    <table class="tarballs"><thead><tr><th>File</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** The SDK tag's result line (src/sdk-release.ts SdkTagResult). */
export function sdkTagLine(res) {
  if (!res) return { kind: 'warning', text: 'Not pushed.' };
  if (res.outcome === 'pushed') return { kind: 'success', text: `Pushed ${res.tag} on ${short(res.commit ?? '', 7)}.` };
  if (res.outcome === 'stopped') return { kind: 'warning', text: 'Not pushed. Nothing was tagged.' };
  return { kind: 'danger', text: `Not pushed: ${res.why ?? 'see the output'}` };
}

/** The tarballs' result line (src/sdk-release.ts TarballResult). */
export function tarballLine(res) {
  if (!res) return { kind: 'warning', text: 'Not built.' };
  if (res.outcome === 'built') return { kind: 'success', text: res.already ? 'Built already. A rebuild from the tag gives the same sums.' : 'Built. SHA256SUMS checked.' };
  if (res.outcome === 'stopped') return { kind: 'warning', text: 'Stopped. Nothing was written to the folder.' };
  return { kind: 'danger', text: `Not built: ${res.why ?? 'see the output'}` };
}

const RUNNING_TITLE = { 'coop-canary': 'COOP check…', 'sdk-tag': 'Tagging…', 'sdk-tarballs': 'Building tarballs…' };
const RUNNING_SUB = { 'coop-canary': 'up to 5 min', 'sdk-tag': 'asks before it pushes', 'sdk-tarballs': 'a few minutes' };

/**
 * The press of the Tag button, tied to the run it started: the first SDK tag run that is not the one there before
 * (`before`). Another page's run, or a later one, is never compared with this press.
 * @param {{commit: string|null, before: string|null, run: string|null}|null} press
 * @param {any} run the deploy state's run
 */
export const tieTagPress = (press, run) => (press && !press.run && run && run.kind === 'sdk-tag' && run.id !== press.before ? { ...press, run: run.id } : press);

/** A commit on its own, larger line. */
const commitLine = (c) => `<p class="commit"><code title="${esc(c)}">${esc(short(c))}</code></p>`;

/**
 * The Release box: the COOP check, the SDK tag and the tarballs; a run while it runs (the tag's question, Stop, its
 * output), its result, the last COOP pass noted for a commit, and the tarballs already built.
 * @param {any} d the deploy state (/api/deploy)
 * @param {{error?: string, sending?: boolean, now?: number, tagPress?: {commit: string|null, before: string|null, run: string|null}|null}} [o]
 */
export function renderRelease(d, o = {}) {
  if (!d) return '<p class="muted">Reading…</p>';
  if (d.error) return `<div class="jp-alert jp-alert-danger">${esc(d.error)}</div>`;
  const r = d.run && isReleaseKind(d.run.kind) ? d.run : null;
  const err = o.error ? `<div class="jp-alert jp-alert-danger">${esc(o.error)}</div>` : '';
  const lines = (open) => (r && r.lines.length ? `<details${open ? ' open' : ''}><summary>Output</summary><pre class="log" id="release-lines">${esc(r.lines.join('\n'))}</pre></details>` : '');
  if (r && !r.done) {
    const q = r.question;
    const waiting = Boolean(q && q.push);
    // The question's commit is the one tagged; the one under the button at the press may be older.
    const shown = waiting && o.tagPress && o.tagPress.run === r.id ? o.tagPress.commit : null;
    const changed = shown && shown !== q.push.commit ? `<p><strong>The commit changed.</strong> It was <code title="${esc(shown)}">${esc(short(shown))}</code> when you pressed Tag. Now it is:</p>` : '';
    const ask = waiting
      ? `<div class="jp-alert jp-alert-warning confirm tag-ask">
          ${changed}${commitLine(q.push.commit)}
          <p>Pushes <code>${esc(q.push.tag)}</code> on this commit. Type <code>${esc(q.code ?? '')}</code> or <code>${esc(q.env)}</code> to push.</p>
          <div class="actions"><input id="confirm-input" class="jp-input" autocomplete="off" spellcheck="false" aria-label="Your answer" data-question="${esc(q.id)}" data-code="${esc(q.code ?? '')}" data-env="${esc(q.env)}">
          <button type="button" class="jp-btn jp-btn-primary" data-act="confirm" disabled>Push</button>
          <button type="button" class="jp-btn jp-btn-secondary" data-act="stop-run"${o.sending ? ' disabled' : ''}>Stop</button></div>
        </div>`
      : '';
    const stop = !ask && r.stoppable ? `<div class="actions"><button type="button" class="jp-btn jp-btn-secondary" data-act="stop-run"${o.sending ? ' disabled' : ''}>Stop</button></div>` : '';
    const head = waiting
      ? `<div class="row"><div><div class="big">Waiting for you</div><div class="sub">Check the commit, then type the code.</div></div>${badge('warning', 'Waiting')}</div>`
      : `<div class="row"><div><div class="big">${RUNNING_TITLE[r.kind]}</div><div class="sub">${esc(when(r.startedAt))} · ${RUNNING_SUB[r.kind]}</div></div>${statusBadge('running')}</div>`;
    return `${head}${err}${ask}${stop}${lines(true)}`;
  }
  const busy = d.busy ? `<p class="muted">The console is busy on ${esc(d.busy)}.</p>` : d.elsewhere ? '<p class="muted">A deploy is running in a terminal.</p>' : '';
  const off = busy || o.sending ? ' disabled' : '';
  let result = '';
  if (r && r.kind === 'coop-canary') {
    const line = coopResultLine(r);
    result = `<div class="jp-alert jp-alert-${COOP_ALERT[line.exit] ?? 'warning'}">${esc(line.text)}</div>`;
  } else if (r && r.kind === 'sdk-tag') {
    const line = sdkTagLine(r.result);
    result = `<div class="jp-alert jp-alert-${line.kind}">${esc(line.text)}</div>`;
  } else if (r && r.kind === 'sdk-tarballs') {
    const line = tarballLine(r.result);
    const res = r.result;
    // Sums that differ: the folder's and the rebuild's, both shown.
    const both = res?.existing ? `<p class="sub">In the folder:</p>${tarballTable(res.folder, res.existing)}<p class="sub">From the rebuild:</p>${tarballTable(res.folder, res.files)}` : '';
    result = `<div class="jp-alert jp-alert-${line.kind}">${esc(line.text)}</div>${res?.outcome === 'built' ? tarballTable(res.folder, res.files) : both}`;
  }
  const p = d.coopPass;
  const age = p ? (o.now ?? Date.now()) - Date.parse(p.passedAt) : 0;
  const expired = p && (p.expired || !(age >= 0) || age > (p.maxAgeMs ?? 86_400_000));
  const pass = p
    ? `<p class="sub">Last pass: <code title="${esc(p.commit)}">${esc(short(p.commit))}</code> · ${esc(when(p.passedAt))}${expired ? ` · ${badge('warning', 'expired')} (over 24 h: run it again)` : ` · ${esc(duration(age))} ago`}</p>`
    : '<p class="sub">No COOP pass yet.</p>';
  const sdk = d.sdk ?? null;
  const tagLabel = sdk && sdk.version ? `Tag sdk-v${esc(sdk.version)}` : 'Tag SDK';
  const tagOff = off || !(sdk && sdk.version) ? ' disabled' : '';
  const tagOn = sdk && sdk.version && sdk.commit ? `<p class="sub">Tag sdk-v${esc(sdk.version)} would go on <code title="${esc(sdk.commit)}">${esc(short(sdk.commit))}</code></p>` : '';
  const sdkNote = sdk && sdk.problem ? `<p class="sub">${esc(sdk.problem)}</p>` : '';
  // The tarballs already in the release folder (shown when the last run here didn't just show them).
  // What the folder says it was built from; only a build or rebuild here confirms it.
  const bf = sdk && sdk.builtFrom;
  const builtLine = bf
    ? bf.confirmed
      ? `<p class="sub">Tarballs built from <code>${esc(bf.tag)}</code> (<code>${esc(short(bf.commit, 7))}</code>):</p>`
      : `<p class="sub">Folder says: built from <code>${esc(bf.tag)}</code> (<code>${esc(short(bf.commit, 7))}</code>) on ${esc(when(bf.builtAt))}. Not confirmed here yet: Build tarballs rebuilds and compares.</p>`
    : '';
  const built = sdk && sdk.files && sdk.files.length && bf && !(r && r.kind === 'sdk-tarballs' && r.result?.outcome === 'built') ? `${builtLine}${tarballTable(sdk.folder, sdk.files)}` : '';
  return `${busy}${err}<div class="actions"><button type="button" class="jp-btn jp-btn-primary" data-act="coop"${off}>COOP check</button>
      <button type="button" class="jp-btn jp-btn-secondary" data-act="sdk-tag"${tagOff}>${tagLabel}</button>
      <button type="button" class="jp-btn jp-btn-secondary" data-act="tarballs"${off}>Build tarballs</button></div>
    ${tagOn}${result}${pass}${sdkNote}${built}
    <p class="muted">Run the COOP check before each release. Checks that Google's sign-in pages don't break the login popup. About 1.5 min. A pass counts for 24 h.</p>
    <p class="muted">The SDK tag goes on the deployed develop commit, after the deploy's checks and a COOP check pass. The tarballs are built from the tag.</p>${lines(false)}`;
}

/**
 * A signing step's question: "What is signed" (public values only), then the code to type. Its input takes the code
 * only (data-env is empty).
 */
function signQuestion(q, o) {
  const s = q.sign;
  const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
  return `<div class="jp-alert jp-alert-warning confirm">
      <p><strong>What is signed</strong></p>
      <dl class="three">${row('Signed by', esc(s.signedBy))}${row('Key', `<code>${esc(s.key)}</code> <span class="muted">${esc(s.keyFile)}</span>`)}${row('To', esc(s.to))}${row('Call', esc(s.call))}${row('Arguments', `<code>${esc(s.args)}</code>`)}${row('Deposit', esc(s.deposit))}${row('Gas', esc(s.gas))}</dl>
      <p>Signs one transaction. Type <code>${esc(q.code)}</code> to send.</p>
      <div class="actions"><input id="confirm-input" class="jp-input" autocomplete="off" spellcheck="false" aria-label="Your answer" data-question="${esc(q.id)}" data-code="${esc(q.code ?? '')}" data-env="">
      <button type="button" class="jp-btn jp-btn-primary" data-act="confirm" disabled>Send</button>
      <button type="button" class="jp-btn jp-btn-secondary" data-act="stop-run"${o.sending ? ' disabled' : ''}>Stop</button></div>
    </div>`;
}

/**
 * After a deploy that ended without a word: one line (under Resume, or why there is none) and, for a stop in the
 * databases, what to do in the terminal (text and commands to copy; the console runs none of them).
 * @param {{line: string, recovery: {text?: string, cmd?: string}[]}} l
 * @param {boolean} resumable
 */
function lostNote(l, resumable) {
  const steps = (l.recovery ?? []).map((x) => `<li>${x.text ? esc(x.text) : ''}${x.cmd ? cmdLine(x.cmd) : ''}</li>`).join('');
  return `<div class="${resumable ? 'sub' : 'jp-alert jp-alert-warning'} lost"><p>${esc(l.line)}</p>${steps ? `<ul class="recovery">${steps}</ul>` : ''}</div>`;
}

/** Whether an answer typed in the Deploy box is one the question takes: the plan's code or the env name. */
export const answerFits = (typed, code, env) => {
  const t = String(typed ?? '').trim();
  return t !== '' && (t === env || (code !== '' && t === code));
};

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
 * Propose, Approve and Execute, by where the upgrade stands: one button per council member (a key is never picked for
 * the person); Approve for the members who have not voted on this build's proposal; Execute once the chain's clock
 * passes the wait. Off without --sign, and while an unclear send is checked.
 * @param {any} c the contract view
 * @param {number} chainNow
 * @param {{off: boolean, sign?: boolean, unsure?: boolean}} a
 */
function signButtons(c, chainNow, a) {
  const b = c.build;
  if (!b || b.from === 'executed') return '';
  if (!a.sign) return '<p class="muted">Signing is off. Start with <code>--sign</code>.</p>';
  const off = a.off || a.unsure ? ' disabled' : '';
  const btn = (step, label, extra = '') => `<button type="button" class="jp-btn jp-btn-primary" data-act="sign" data-step="${step}"${extra}${off}>${label}</button>`;
  const note = a.unsure ? `<p class="muted">${esc(SEND_LINE.unsure)}</p>` : '';
  if (b.from === 'prepared') return `${note}<div class="actions">${c.members.map((x) => btn('propose', `Propose as ${esc(memberShort(x))}`, ` data-member="${esc(x)}"`)).join('')}</div>`;
  if (b.from === 'proposal') {
    const prop = c.proposals.filter((p) => p.upgradeTo === b.codeHash).at(-1);
    if (!prop) return note;
    const voted = new Set([...prop.approvals, ...prop.rejections]);
    const left = prop.needed - prop.approvals.length;
    const more = left === 1 ? '<p class="sub">Needs one more approval.</p>' : '';
    return `${note}${more}<div class="actions">${c.members.filter((x) => !voted.has(x)).map((x) => btn('approve', `Approve as ${esc(memberShort(x))}`, ` data-member="${esc(x)}" data-proposal="${esc(prop.id)}"`)).join('')}</div>`;
  }
  if (b.from === 'pending' && c.pending) {
    const ready = chainNow >= c.pending.readyAtMs;
    const line = ready ? 'Ready to execute.' : `Execute from ${esc(clock(c.pending.readyAtMs))} (chain time).`;
    // Never sent by itself: the button turns on, and a person presses it and types the code.
    return `${note}<p class="sub">${line}</p><div class="actions"><button type="button" class="jp-btn jp-btn-primary" data-act="sign" data-step="execute"${ready ? off : ' disabled'}>Execute</button></div>`;
  }
  return note;
}

/**
 * Build and Check (contract:prepare, contract:verify): runs of the console's one slot, shown in the Deploy box.
 * @param {any} c the contract view
 * @param {{off: boolean, elsewhere?: boolean}|null|undefined} a null: the console has no buttons
 */
function contractButtons(c, a) {
  if (!a) return '';
  const checkFirst = c.build?.from === 'executed';
  const off = a.off ? ' disabled' : '';
  const btn = (step, label, primary) => `<button type="button" class="jp-btn ${primary ? 'jp-btn-primary' : 'jp-btn-secondary'}" data-act="contract" data-step="${step}"${off}>${label}</button>`;
  const note = a.elsewhere ? '<p class="muted">A contract step is running in a terminal.</p>' : '';
  // Build again while the council votes on (or has passed) a build: asked first, the env name typed.
  const ask = a.confirming && buildUnderWay(c)
    ? `<div class="jp-alert jp-alert-warning confirm">
        <p>An upgrade is under way. Build again? It replaces the build the council is voting on. Type <code>${esc(c.env)}</code> to build.</p>
        <div class="actions"><input id="build-confirm-input" class="jp-input" autocomplete="off" spellcheck="false" aria-label="Your answer" data-env="${esc(c.env)}">
        <button type="button" class="jp-btn jp-btn-primary" data-act="build-confirm" disabled>Build</button>
        <button type="button" class="jp-btn jp-btn-secondary" data-act="build-cancel">Cancel</button></div>
      </div>`
    : '';
  return `${note}${ask || `<div class="actions">${btn('build', 'Build', !checkFirst)}${btn('check', 'Check', checkFirst)}</div>`}
    <p class="muted">Build: <code>contract:prepare</code>. Check: <code>contract:verify</code>. No keys; output under Deploy.</p>
    <p class="muted">Don't switch branches while it builds.</p>`;
}

/** An upgrade is in flight: a proposal for a build, or a passed one waiting to execute. Build then asks first. */
export const buildUnderWay = (c) => c?.build?.from === 'proposal' || c?.build?.from === 'pending';

/**
 * @param {any} c the contract view
 * @param {number} chainNow the chain's time now (ms): its block time plus the time since
 * @param {{actions?: {off: boolean, elsewhere?: boolean, confirming?: boolean, sign?: boolean, unsure?: boolean}|null}} [o] the
 *   Build and Check buttons (none: status only); confirming: Build was pressed while an upgrade is under way; sign: the
 *   console was started with --sign (Propose, Approve, Execute); unsure: an unclear send is being checked
 */
export function renderContract(c, chainNow, o = {}) {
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
    ? `<div class="sub">${c.source.blocked ? `<p class="warn">The next deploy:all on ${esc(c.source.at)} would refuse: ${c.source.why ? esc(c.source.why).split('\n').join('<br>') : 'no contract:verify pass shows the live contract is this source\'s build.'}</p>` : ''}${c.source.needsCargo ? `<p class="muted">Whether the next deploy:all on ${esc(c.source.at)} needs a contract upgrade: needs a cargo check (runs at deploy).</p>` : ''}<details><summary>Contract and the next deploy</summary><p class="muted">${esc(c.source.at)}: ${esc(c.source.line)}</p></details></div>`
    : '';
  return `
    <div class="row"><div><div class="big">${big}</div><div class="sub">${liveLine}</div></div>${pill}</div>
    ${findings}${b ? legs(upgradeLegs(c, chainNow)) : ''}${next}${o.actions ? signButtons(c, chainNow, o.actions) : ''}${contractButtons(c, o.actions)}${props}${source}
    <p class="muted">Council: ${esc(c.members.join(', '))} (${esc(c.dao ?? '')}). One vote per person.</p>`;
}

// ---- History ----

/** Commands shown by another name in the history. */
const COMMAND_NAMES = { 'coop-canary': 'COOP check', 'sdk-tag': 'SDK tag', 'sdk-tarballs': 'SDK tarballs' };

/** @param {any} r runs view */
export function renderHistory(r) {
  if (!r) return '<p class="muted">Reading…</p>';
  if (r.error) return `<div class="jp-alert jp-alert-danger">${esc(r.error)}</div>`;
  if (!r.history.length) return '<p class="muted">No deploys here yet.</p>';
  const rows = r.history
    .map((h) => {
      if (h.upgrade) {
        const u = h.upgrade;
        const name = u.proposal !== null ? `contract upgrade #${esc(u.proposal)}` : 'contract upgrade';
        const code = u.codeHash ? ` · <code title="${esc(u.codeHash)}">${esc(short(u.codeHash))}</code>` : '';
        const steps = u.legs.map((l) => `${STATE_ICON[l.state] ?? ''} ${esc(l.label)}${l.note ? ` (${esc(l.note)})` : ''}`).join(' · ');
        return `<tr><td>${esc(when(h.at))}</td><td>${name}${code}<div class="muted small">${steps}</div></td><td>${statusBadge(u.status)}</td><td class="num">${esc(duration(Date.parse(u.lastAt) - Date.parse(u.startedAt)))}</td></tr>`;
      }
      const t = h.tag;
      const run = h.run;
      const what = [run ? esc(COMMAND_NAMES[run.command] ?? run.command) : 'tag', t ? esc(t.name) : '', t?.prs !== null && t?.prs !== undefined ? `${esc(t.prs)} PR${t.prs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      const resumed = run?.resumedBy ? ` <span class="muted">resumed by the run of ${esc(when(run.resumedBy.at))}</span>` : '';
      const status = run ? `${statusBadge(run.status)}${run.failedAt && run.status !== 'pass' ? ` <span class="muted">at ${esc(run.failedAt)}</span>` : ''}${resumed}` : badge('success', 'Tagged');
      return `<tr><td>${esc(when(h.at))}</td><td>${what}</td><td>${status}</td><td class="num">${run ? esc(duration(run.durationMs)) : ''}</td></tr>`;
    })
    .join('');
  return `<div class="jp-table-wrap"><table class="jp-table"><tbody>${rows}</tbody></table></div>
    ${r.unreadable ? `<p class="muted">${esc(r.unreadable)} record(s) could not be read.</p>` : ''}
    <p class="muted">Runs and contract steps from this machine (.secrets/&lt;env&gt;/runs/); tags from git.</p>`;
}

const PR_STATE = { OPEN: ['info', 'open'], MERGED: ['success', 'merged'], CLOSED: ['neutral', 'closed'] };
const PR_MERGEABLE = { MERGEABLE: 'can merge', CONFLICTING: 'has conflicts', UNKNOWN: 'merge state unknown' };
const count = (l) => (Array.isArray(l) ? l.length : 0);
/** The real count when the server sent one (the list is cut), else the list's length. */
const real = (n, l) => (Number.isInteger(n) && n >= count(l) ? n : count(l));
/** What a pass carries besides the pass, as deploy:env lists it: skipped steps, retried tests, earlier failures. */
function stampExtras(s) {
  const parts = [];
  if (real(s.skippedCount, s.skipped)) parts.push(`${real(s.skippedCount, s.skipped)} skipped`);
  if (real(s.flakyCount, s.flaky)) parts.push(`${real(s.flakyCount, s.flaky)} passed only on a retry`);
  if (real(s.earlierFailuresCount, s.earlierFailures)) parts.push(`${real(s.earlierFailuresCount, s.earlierFailures)} failed in an earlier run`);
  if (!parts.length) return { text: '', details: '' };
  const items = [...(s.skipped ?? []).map((x) => `Skipped: ${x}`), ...(s.flaky ?? []).map((x) => `Retry: ${x}`), ...(s.earlierFailures ?? []).map((x) => `Earlier failure: ${x}`)];
  return { text: `, with ${parts.join(', ')}`, details: `<details><summary>Details</summary><ul class="held">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` };
}
/** A recorded full check: passed (and what it carries), too old, dated ahead, or none. */
const stampLine = (s) => {
  if (!s) return 'Full check: commit not fetched here.';
  if (s.status === 'none') return 'No full check yet.';
  if (s.status === 'future') return `Full check dated in the future${s.finishedAt ? ` (${esc(when(s.finishedAt))})` : ''}: run it again.`;
  if (s.status === 'old') return 'Full check too old: run it again.';
  const x = stampExtras(s);
  return `Full check passed${s.finishedAt ? ` (${esc(when(s.finishedAt))})` : ''}${esc(x.text)}.${x.details}`;
};

/**
 * The Release panel (read only): next against develop, the held PRs, the release PR and the full checks.
 * @param {any} p the /api/release answer
 */
export function renderReleasePanel(p) {
  if (!p) return '<p class="muted">Reading…</p>';
  if (p.error) return `<div class="jp-alert jp-alert-danger">${esc(p.error)}</div>`;
  const n = p.next ?? {};
  const ahead = Number.isSafeInteger(n.ahead) ? n.ahead : null;
  const nextLine =
    ahead === null ? 'next or develop not fetched here.' : ahead === 0 ? 'next has nothing new for develop.' : `next is ${esc(ahead)} commit${ahead === 1 ? '' : 's'} ahead of develop.`;
  const fetched = p.fetchedAt ? `<p class="sub">Last fetched ${esc(when(p.fetchedAt))}. The console doesn't fetch.</p>` : '<p class="sub">Never fetched here.</p>';
  const nextStamp = n.commit ? `<div class="sub">next <code title="${esc(n.commit)}">${esc(short(n.commit, 7))}</code>: ${stampLine(n.stamp)}</div>` : '';
  const h = p.held ?? {};
  const held = h.error
    ? `<p class="sub">Held: ${esc(h.error)}</p>`
    : Array.isArray(h.prs) && h.prs.length
      ? `<p class="sub">Held (not in the release):</p><ul class="held">${h.prs.map((x) => `<li>#${esc(x.number)} ${esc(x.title)}</li>`).join('')}</ul>${Number(h.more) > 0 ? `<p class="sub">and ${esc(Number(h.more))} more</p>` : ''}`
      : '<p class="sub">Held: none.</p>';
  const r = p.release;
  let rel = '<p class="sub">No release branch.</p>';
  if (r) {
    const pr = r.pr;
    if (pr) {
      const base = pr.intoDevelop ? `Into <code>${esc(pr.base)}</code>` : `${badge('warning', 'not into develop')} (base <code>${esc(pr.base)}</code>)`;
      const mismatch = r.headMatches === false ? `<p class="jp-alert jp-alert-warning">GitHub's head <code>${esc(short(pr.head, 7))}</code> differs from the fetched branch${r.local ? ` (<code>${esc(short(r.local, 7))}</code>)` : ''}. Fetch, or check the PR.</p>` : '';
      const check = pr.intoDevelop ? `: ${stampLine(r.stamp)}` : '';
      rel = `<p>Release PR #${esc(pr.number)} <code>${esc(r.branch)}</code> ${badge(...(PR_STATE[pr.state] ?? ['neutral', pr.state]))}</p>
        <div class="sub">${base}${pr.state === 'OPEN' ? ` · ${esc(PR_MERGEABLE[pr.mergeable] ?? PR_MERGEABLE.UNKNOWN)}` : ''} · head <code title="${esc(pr.head)}">${esc(short(pr.head, 7))}</code>${check}</div>${mismatch}`;
    } else rel = `<p><code>${esc(r.branch)}</code></p><p class="sub">${esc(r.error ?? 'No PR for this branch.')}</p>`;
  }
  return `<p>${nextLine}</p>${fetched}${nextStamp}${rel}${held}<p class="muted">To hold a PR out of a release, add the <code>hold</code> label on GitHub. Read only: merge on GitHub.</p>`;
}
