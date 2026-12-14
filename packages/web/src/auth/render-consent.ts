// The auto-approve consent screen (docs/batch-b-spec.md "Consent"): the app name and verified origin, the label, every
// contract with its name, short address and explorer link, the functions, the address rule (with a warning for any
// 'any'), the limits and the duration: the actual end time the vault sent (`expiresAtMs`, bound by the consent digest).
// Rendered from the policy the popup validated itself.
//
// Contract names (docs/decisions.md D44): a contract on Hana's verified list (@hana-id/core verified-contracts.ts,
// built into this bundle) shows "✓ {verified name}"; any other shows the partner's name as "{name} · named by {app}",
// with check marks removed from it, and flagged when it imitates a verified name or protocol.
import {
  type ContractChain,
  STELLAR_MAINNET_PASSPHRASE,
  STELLAR_TESTNET_PASSPHRASE,
  type NameCollision,
  displayPartnerName,
  evmChainInfo,
  evmNativeUnits,
  explorerContractUrl,
  explorerFor,
  nameCollision,
  shortAddress,
  verifiedContractOnAll,
} from '@hana-id/core';
import type { AutoApprovePolicyV1, FunctionRule } from '@hana-id/core/policy';
import { BRAND } from '@hana-id/brand';
import { appAtStart, appInLine, appTitle } from './app-name.ts';
import { type Child, type Dom, originText, row, rows, withoutEmptyLists } from './dom.ts';
import { formatUnits } from './format-units.ts';
import { RED_REASON_ID, detailsSection } from './render-approval.ts';
import { alert } from './ui.ts';

const mono = (d: Dom, text: string) => d.h('code', { class: 'mono' }, text);
/** The policy's facts in the design system's key/value rows (D765). */
const facts = (d: Dom, entries: Parameters<typeof rows>[1]): HTMLDListElement => rows(d, entries, 'jp-kv facts');

function rule(d: Dom, r: FunctionRule): HTMLElement {
  if (r.decoder !== undefined) return d.h('span', { class: 'muted' }, `checked by ${BRAND.company} (${r.decoder})`);
  return r.addressArgs === 'any'
    ? d.h('strong', { class: 'danger' }, 'can send to anyone')
    : d.h('span', { class: 'muted' }, 'only to you or the programs listed here');
}

/** "12 h", "1 h 30 min", "45 min". */
export function formatDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return [h > 0 ? `${h} h` : '', m > 0 ? `${m} min` : ''].filter(Boolean).join(' ');
}

/** Shown after "named by {app}" when the partner's name imitates a verified one. */
export function collisionText(c: NameCollision): string {
  return c.kind === 'verified-name' ? `not the ${c.entry.name} ${BRAND.company} checked` : `not a ${c.protocol} program ${BRAND.company} checked`;
}

/** A partner-named contract whose name imitates a verified one, on these chains. */
const imitates = (chains: readonly ContractChain[], address: string, name: string): boolean =>
  verifiedContractOnAll(chains, address) === null && nameCollision(name, chains, address) !== null;

/**
 * A policy contract's name line: "✓ {verified name}", or "{partner name} · named by {app}" (flagged when it imitates a
 * verified name); then the short address (the full one in its title) and a link to each chain's explorer, if known.
 */
export function contractLine(d: Dom, chains: readonly ContractChain[], address: string, partnerName: string, appName: string): HTMLElement {
  const verified = verifiedContractOnAll(chains, address);
  let name: HTMLElement;
  if (verified) {
    name = d.h('strong', { class: 'verified', attrs: { title: `Checked by ${BRAND.company}` } }, `✓ ${verified.name}`);
  } else {
    const collision = nameCollision(partnerName, chains, address);
    name = d.h(
      'span',
      { class: 'partner-named' },
      d.h('strong', {}, displayPartnerName(partnerName) || 'Unnamed program'),
      d.h('span', { class: 'muted' }, ` · named by ${appInLine(appName)}`),
      collision ? d.h('strong', { class: 'danger name-warning' }, ` — ${collisionText(collision)}`) : null,
    );
  }
  const links: Child[] = [];
  for (const chain of chains) {
    const url = explorerContractUrl(chain, address);
    const explorer = explorerFor(chain);
    if (url && explorer) links.push(' · ', d.h('a', { class: 'explorer', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }, `View on ${explorer.name}`));
  }
  return d.h('p', { class: 'contract' }, name, ' ', d.h('code', { class: 'mono contract-address', attrs: { title: address } }, shortAddress(address)), ...links);
}

function hasAny(policy: AutoApprovePolicyV1): boolean {
  const s = policy.stellar?.contracts.some((c) => c.functions.some((f) => f.addressArgs === 'any')) ?? false;
  const e = policy.evm?.chains.some((ch) => ch.contracts.some((c) => c.selectors.some((f) => f.addressArgs === 'any'))) ?? false;
  return s || e;
}

function hasImitation(policy: AutoApprovePolicyV1): boolean {
  const s = policy.stellar;
  const stellarChains: ContractChain[] = (s?.networkPassphrases ?? []).map((p) => ({ kind: 'stellar', networkPassphrase: p }));
  return (
    (s?.contracts.some((c) => imitates(stellarChains, c.id, c.name)) ?? false) ||
    (policy.evm?.chains.some((ch) => ch.contracts.some((c) => imitates([{ kind: 'evm', chainId: ch.chainId }], c.address, c.name))) ?? false)
  );
}

/** Shown for the native coin of a chain Hana can't name. */
export const UNKNOWN_NATIVE_COIN = 'of this network’s own coin';

/**
 * A native amount with its unit: "0.001 ETH (1000000000000000 wei)", or, on a chain Hana can't name, "0.001 of this
 * chain’s native coin (1000000000000000 wei)". On Hedera the raw number is in weibars: "1.5 HBAR (1500000000000000000
 * weibars)".
 */
export function nativeAmount(chainId: number, wei: string): string {
  const info = evmChainInfo(chainId);
  // The chain's own unit name and decimals (`evmNativeUnits`, the same source as the approval window's details, D922):
  // Hedera's relay counts HBAR in weibars (18 decimals), not the tinybars (8) other tools show.
  const units = evmNativeUnits(chainId);
  return `${formatUnits(wei, units.decimals)} ${info ? info.nativeSymbol : UNKNOWN_NATIVE_COIN} (${wei} ${units.smallest})`;
}

/**
 * An EVM chain's heading: Hana's own name for it with the number beside it in small text ("Sepolia (testnet)" and
 * "EVM chain 11155111"), or the number alone for a chain Hana doesn't know. Never a name the app supplied.
 */
export function evmChainHeading(d: Dom, chainId: number, tag: 'h2' | 'h3' = 'h2'): HTMLElement {
  const info = evmChainInfo(chainId);
  if (!info) return d.h(tag, {}, `Ethereum-style network no. ${chainId}`);
  return d.h(tag, {}, info.label, ' ', d.h('span', { class: 'muted chain-id' }, `network no. ${chainId}`));
}

/**
 * D1058 (T4): an EVM chain's heading in the shorter window's main view: Hana's own name alone ("Base (real money)"),
 * its number in the fold; a chain Hana can't name keeps the number, the only thing that tells it apart.
 */
function evmChainName(d: Dom, chainId: number): HTMLElement {
  const info = evmChainInfo(chainId);
  return d.h('h2', {}, info ? info.label : `Ethereum-style network no. ${chainId}`);
}

/** D1058 (T1): a native amount with its unit, without the raw number ("0.001 ETH"); the raw one is in the fold. */
function nativeAmountShort(chainId: number, wei: string): string {
  const info = evmChainInfo(chainId);
  return `${formatUnits(wei, evmNativeUnits(chainId).decimals)} ${info ? info.nativeSymbol : UNKNOWN_NATIVE_COIN}`;
}

/** A Stellar network's plain name in front of its passphrase (D853: the raw value stays, with a plain label). */
const stellarNetworkName = (passphrase: string): string =>
  passphrase === STELLAR_MAINNET_PASSPHRASE ? 'Stellar (real money)' : passphrase === STELLAR_TESTNET_PASSPHRASE ? 'Stellar (test network)' : `A Stellar network ${BRAND.company} doesn’t know`;

/** An absolute time in the user's locale, with the date: "28 Oct 2026, 21:30". */
export function formatEndTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export interface ConsentView {
  readonly policy: AutoApprovePolicyV1;
  readonly appName: string;
  readonly parentOrigin: string;
  /** When the consent would end (the vault's min(now + maxConsentMs, session expiry)). */
  readonly expiresAtMs: number;
  /** Now, for "about … from now". */
  readonly nowMs: number;
  /**
   * D1049 (simpler approvals, piece 3; only with the build's switch on): say on the view whether it has a red line
   * (`data-red="true" | "false"`: a rule that can send to anyone, or programs named like ones Journear checked), and
   * give the first red line the id `RED_REASON_ID` (render-approval.ts), which the page names in "Allow anyway"'s
   * `aria-describedby` (these lines have no bold lead: the whole line describes it). Absent: the view is as before.
   */
  readonly markRed?: true;
  /**
   * D1058 (simpler approvals, piece 5; only with the build's switch `HanaEnv.simplerConsent` on): the shorter window, a
   * short main view and today's rows word for word inside one "More details" fold, closed at first. Absent: the view is
   * as before, byte for byte.
   */
  readonly simple?: true;
}

/**
 * Shown on every consent screen (sweep CORE-3, D116): stopping auto-approving can't take back signatures the app
 * already has.
 */
export const lingeringSignaturesNote = (appName: string): string =>
  `Approvals made under these rules go to ${appInLine(appName)}. Stopping doesn’t cancel the ones it already has. Each one stays usable until its own end time, which can be later than when you stop.`;

/** The window's red lines (D809: in view, never folded), in today's words and order; the first one gets `RED_REASON_ID` when marked. */
function redLines(d: Dom, view: ConsentView, anyLine: boolean, imitation: boolean): Child[] {
  return [
    anyLine ? alert(d, 'danger', { class: 'danger', ...(view.markRed ? { attrs: { id: RED_REASON_ID } } : {}) }, 'Some actions below can send your money or tokens to anyone. Allow this only if you trust this app completely.') : null,
    imitation
      ? alert(d, 'danger', { class: 'danger', ...(view.markRed && !anyLine ? { attrs: { id: RED_REASON_ID } } : {}) }, `${appAtStart(view.appName)} gave some programs below names that look like ones ${BRAND.company} checked, but they are different programs. It may be a scam. Don’t allow this unless you know why.`)
      : null,
  ];
}

/**
 * Today's rows from the first network to the note, word for word: every network, program, action, signature, limit and
 * the note. The whole body below the boxes with the switch off (headings `h2`), and the fold's body with it on (`h3`).
 */
function technicalRows(d: Dom, view: ConsentView, tag: 'h2' | 'h3'): Child[] {
  const { policy, appName } = view;
  const parts: Child[] = [];
  if (policy.stellar) {
    const s = policy.stellar;
    const chains: ContractChain[] = s.networkPassphrases.map((p) => ({ kind: 'stellar', networkPassphrase: p }));
    parts.push(
      d.h(tag, {}, 'Stellar'),
      facts(d, [
        row(d, s.networkPassphrases.length === 1 ? 'Network' : 'Networks', ...s.networkPassphrases.flatMap((p, i) => [i > 0 ? '; ' : '', `${stellarNetworkName(p)}: `, mono(d, p)])),
        row(d, 'Most network fee each time', `${formatUnits(s.maxFeeStroops, 7)} XLM`),
        s.changeTrustAssets && s.changeTrustAssets.length > 0 && row(d, 'May let your account hold', ...s.changeTrustAssets.flatMap((a, i) => [i > 0 ? ', ' : '', mono(d, a)])),
        s.addresses && s.addresses.length > 0 && row(d, 'Can also send to', ...s.addresses.flatMap((a, i) => [i > 0 ? ', ' : '', mono(d, a)])),
      ]),
      d.h(
        'ul',
        { class: 'contracts' },
        ...s.contracts.map((c) =>
          d.h(
            'li',
            {},
            contractLine(d, chains, c.id, c.name, appName),
            d.h('ul', {}, ...c.functions.map((f) => d.h('li', {}, 'Action ', mono(d, f.name), ': ', rule(d, f)))),
          ),
        ),
      ),
    );
  }

  for (const ch of policy.evm?.chains ?? []) {
    parts.push(
      evmChainHeading(d, ch.chainId, tag),
      facts(d, [
        row(d, 'Most it can send each time, fees included', nativeAmount(ch.chainId, ch.maxValueWei)),
        row(d, 'Most it can send a day, fees included', nativeAmount(ch.chainId, ch.maxValueWeiPerDay)),
        row(d, 'Most network fee each time', nativeAmount(ch.chainId, ch.maxFeeWei)),
        ch.addresses && ch.addresses.length > 0 && row(d, 'Can also send to', ...ch.addresses.flatMap((a, i) => [i > 0 ? ', ' : '', mono(d, a)])),
      ]),
      d.h(
        'ul',
        { class: 'contracts' },
        ...ch.contracts.map((c) =>
          d.h(
            'li',
            {},
            contractLine(d, [{ kind: 'evm', chainId: ch.chainId }], c.address, c.name, appName),
            d.h('ul', {}, ...c.selectors.map((f) => d.h('li', {}, 'Action ', mono(d, f.signature), ': ', rule(d, f)))),
          ),
        ),
      ),
      ch.typedData && ch.typedData.length > 0
        ? d.h('div', {}, d.h('p', {}, 'Signatures it may approve:'), d.h('ul', {}, ...ch.typedData.map((t) => d.h('li', {}, mono(d, t.primaryType), ' for the program ', mono(d, t.verifyingContract)))))
        : null,
    );
  }

  parts.push(
    d.h(tag, {}, 'Limits'),
    facts(d, [
      row(d, 'Requests a day', `at most ${policy.limits.perDayCount} (a day starts at midnight UTC; counted on this device)`),
      row(
        d,
        'Until',
        `${formatEndTime(view.expiresAtMs)} (about ${formatDuration(view.expiresAtMs - view.nowMs)} from now), or earlier if you sign out or stop it`,
      ),
    ]),
    alert(d, 'info', { class: 'note lingering' }, lingeringSignaturesNote(appName)),
  );
  return parts;
}

/**
 * D1058's approved words for the shorter window's main view (the Tech Lead, 2026-12-14). Each fact the main view
 * shortens is in the fold in today's words.
 */
export const SIMPLER_CONSENT_TEXT = Object.freeze({
  /** C1: the amber line. */
  amber: 'These won’t ask you again. Anything else still asks you.',
  /** C2: the note (D116's full three sentences are in the fold). */
  note: (appName: string) => `You can stop this any time. Approvals ${appInLine(appName)} already has still work until they run out.`,
  /** N4: the fold's first line, the app's own label, attributed. */
  label: (appName: string, label: string) => `${appAtStart(appName)} calls this “${label}”.`,
  /** The amber line's third sentence, word for word, at the top of the fold. */
  stopAnyWindow: `You can stop this at any time from any ${BRAND.product} window.`,
  /** N1: the token row (EVM; Stellar: the network's coin and tokens). */
  tokens: 'Tokens',
  stellarTokens: 'XLM and tokens',
  noLimit: 'No limit',
  /** N3: after a program the app named. */
  notChecked: `Not checked by ${BRAND.company}`,
});

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * N2 and C5: a program's actions in one line: how many, then the address rule. "can send to anyone" (red, with how many
 * when there are several actions) wins; then "checked by Journear" (a decoder's rule) and "only to you or the programs
 * listed here", each with its number when both are there.
 */
function actionsLine(d: Dom, rules: readonly FunctionRule[]): HTMLElement {
  const n = count(rules.length, 'action', 'actions');
  const any = rules.filter((r) => r.decoder === undefined && r.addressArgs === 'any').length;
  const decoded = rules.filter((r) => r.decoder !== undefined).length;
  const listed = rules.length - any - decoded;
  if (any > 0) return d.h('p', { class: 'actions-line' }, `${n}: `, d.h('strong', { class: 'danger' }, rules.length === 1 ? 'can send to anyone' : `${any} can send to anyone`));
  const checked = `checked by ${BRAND.company}`;
  const onlyListed = 'only to you or the programs listed here';
  const words = decoded === 0 ? onlyListed : listed === 0 ? checked : `${decoded} ${checked}, ${listed} ${onlyListed}`;
  return d.h('p', { class: 'actions-line' }, `${n}: `, d.h('span', { class: 'muted' }, words));
}

/**
 * A program's line in the main view: "✓ {verified name}"; or the app's name for it, "· named by {app}", the short
 * address (the whole one in its title) and "· Not checked by Journear" (N3); a look-alike name's red words in place of
 * that last part (they already say it isn't the checked one). The explorer links are in the fold.
 */
function programLine(d: Dom, chains: readonly ContractChain[], address: string, partnerName: string, appName: string): HTMLElement {
  const verified = verifiedContractOnAll(chains, address);
  if (verified) return d.h('p', { class: 'contract' }, d.h('strong', { class: 'verified', attrs: { title: `Checked by ${BRAND.company}` } }, `✓ ${verified.name}`));
  const collision = nameCollision(partnerName, chains, address);
  return d.h(
    'p',
    { class: 'contract' },
    d.h(
      'span',
      { class: 'partner-named' },
      d.h('strong', {}, displayPartnerName(partnerName) || 'Unnamed program'),
      d.h('span', { class: 'muted' }, ` · named by ${appInLine(appName)}`),
      collision ? d.h('strong', { class: 'danger name-warning' }, ` — ${collisionText(collision)}`) : null,
    ),
    ' ',
    d.h('code', { class: 'mono contract-address', attrs: { title: address } }, shortAddress(address)),
    collision ? null : d.h('span', { class: 'muted not-checked' }, ` · ${SIMPLER_CONSENT_TEXT.notChecked}`),
  );
}

/** The main view's facts (D1058): values in the text face; addresses stay `code.mono`. */
const simpleFacts = (d: Dom, entries: Parameters<typeof rows>[1]): HTMLDListElement => rows(d, entries, 'jp-kv facts simple-facts');
const noLimit = (d: Dom): HTMLElement => d.h('strong', { class: 'words no-limit' }, SIMPLER_CONSENT_TEXT.noLimit);
const addressList = (d: Dom, list: readonly string[]): Child[] => list.flatMap((a, i) => [i > 0 ? ', ' : '', mono(d, a)]);

/**
 * Every address an EVM chain's actions may send to besides you and its programs (core policy/match.ts `evmAllowed`):
 * its `addresses`, then each typed-data verifier that isn't one of its programs or already there, once each. The
 * verifiers count as listed for "only to you or the programs listed here", so they are shown whole in the main view,
 * never only in the fold (security review of PR 388).
 */
function evmAlsoSendTo(ch: NonNullable<AutoApprovePolicyV1['evm']>['chains'][number]): string[] {
  const seen = new Set(ch.contracts.map((c) => c.address.toLowerCase()));
  const out: string[] = [];
  for (const a of [...(ch.addresses ?? []), ...(ch.typedData ?? []).map((t) => t.verifyingContract)]) {
    if (seen.has(a.toLowerCase())) continue;
    seen.add(a.toLowerCase());
    out.push(a);
  }
  return out;
}

const knownStellarNetwork = (p: string): boolean => p === STELLAR_MAINNET_PASSPHRASE || p === STELLAR_TESTNET_PASSPHRASE;

/**
 * D1058: the shorter window's main view below the boxes, then the fold. Limits first (the end time can't be pushed
 * down by a long list of programs), then each network: its name, its limits, "No limit" for tokens, the extra
 * addresses whole, every program by name with its actions' count and rule; then the short note; then "More details"
 * (closed at first, always: nothing a partner sends opens it, D810), whose body is the label, the "stop from any
 * window" sentence and today's rows word for word. The fold is the view's last element: nothing between it and the
 * decision row.
 */
function simpleRows(d: Dom, view: ConsentView): Child[] {
  const { policy, appName } = view;
  const T = SIMPLER_CONSENT_TEXT;
  const parts: Child[] = [
    d.h('h2', {}, 'Limits'),
    simpleFacts(d, [row(d, 'Until', `${formatEndTime(view.expiresAtMs)} (about ${formatDuration(view.expiresAtMs - view.nowMs)} from now)`), row(d, 'Requests a day', `at most ${policy.limits.perDayCount}`)]),
  ];
  if (policy.stellar) {
    const s = policy.stellar;
    const chains: ContractChain[] = s.networkPassphrases.map((p) => ({ kind: 'stellar', networkPassphrase: p }));
    const unknown = s.networkPassphrases.filter((p) => !knownStellarNetwork(p));
    parts.push(
      d.h('h2', {}, s.networkPassphrases.map(stellarNetworkName).join('; ')),
      simpleFacts(d, [
        // A network Journear doesn't know has only its passphrase to tell it apart: kept in view (review of PR 388).
        unknown.length > 0 && row(d, unknown.length === 1 ? 'Network' : 'Networks', ...unknown.flatMap((p, i) => [i > 0 ? '; ' : '', mono(d, p)])),
        row(d, 'Most network fee each time', `${formatUnits(s.maxFeeStroops, 7)} XLM`),
        row(d, T.stellarTokens, noLimit(d)),
        s.changeTrustAssets && s.changeTrustAssets.length > 0 && row(d, 'May let your account hold', count(s.changeTrustAssets.length, 'token', 'tokens')),
        s.addresses && s.addresses.length > 0 && row(d, 'Can also send to', ...addressList(d, s.addresses)),
      ]),
      d.h('ul', { class: 'contracts' }, ...s.contracts.map((c) => d.h('li', {}, programLine(d, chains, c.id, c.name, appName), actionsLine(d, c.functions)))),
    );
  }
  for (const ch of policy.evm?.chains ?? []) {
    const chains: ContractChain[] = [{ kind: 'evm', chainId: ch.chainId }];
    const alsoTo = evmAlsoSendTo(ch);
    parts.push(
      evmChainName(d, ch.chainId),
      simpleFacts(d, [
        row(d, 'Most it can send each time', nativeAmountShort(ch.chainId, ch.maxValueWei)),
        row(d, 'Most it can send a day', nativeAmountShort(ch.chainId, ch.maxValueWeiPerDay)),
        row(d, T.tokens, noLimit(d)),
        alsoTo.length > 0 && row(d, 'Can also send to', ...addressList(d, alsoTo)),
      ]),
      d.h('ul', { class: 'contracts' }, ...ch.contracts.map((c) => d.h('li', {}, programLine(d, chains, c.address, c.name, appName), actionsLine(d, c.selectors)))),
      ch.typedData && ch.typedData.length > 0 ? d.h('p', { class: 'signatures-line' }, `Signatures it may approve: ${count(ch.typedData.length, 'kind', 'kinds')}`) : null,
    );
  }
  parts.push(
    alert(d, 'info', { class: 'note lingering' }, T.note(appName)),
    detailsSection(d, [d.h('p', { class: 'consent-label' }, T.label(appName, policy.label)), d.h('p', {}, T.stopAnyWindow), ...technicalRows(d, view, 'h3')]),
  );
  return parts;
}

/**
 * The consent body (everything above the Allow / Don't allow buttons). `appName` is the window's shown name (`''` when
 * it isn't shown, D970): "Unnamed app" in the "… at {website}" line, "This app" or "this app" in a sentence.
 */
export function renderConsent(d: Dom, view: ConsentView): HTMLElement {
  const { policy, appName, parentOrigin } = view;
  // The window's two red lines (D1049: with the build's switch on, the buttons follow them).
  const anyLine = hasAny(policy);
  const imitation = hasImitation(policy);
  const mark = view.markRed ? { attrs: { 'data-red': String(anyLine || imitation) } } : {};
  if (view.simple) {
    // D1058: red first (D809), then the amber line, then the short rows and the fold.
    return withoutEmptyLists(
      d.h('div', { class: 'consent consent-simple', ...mark }, d.h('h1', {}, 'Allow automatic approvals?'), ...redLines(d, view, anyLine, imitation), alert(d, 'warning', { class: 'warn' }, SIMPLER_CONSENT_TEXT.amber), ...simpleRows(d, view)),
    );
  }
  const parts: Child[] = [
    d.h('h1', {}, 'Allow automatic approvals?'),
    d.h('p', {}, d.h('strong', {}, appTitle(appName)), ' at ', originText(d, parentOrigin), ` wants ${BRAND.company} to approve some requests without asking you each time.`),
    d.h('p', { class: 'label' }, `“${policy.label}”`),
    alert(
      d,
      'warning',
      { class: 'warn' },
      `${BRAND.product} will approve requests that match the rules below without asking you. Anything else still asks you. You can stop this at any time from any ${BRAND.product} window.`,
    ),
    ...redLines(d, view, anyLine, imitation),
    ...technicalRows(d, view, 'h2'),
  ];
  return withoutEmptyLists(d.h('div', { class: 'consent', ...mark }, ...parts));
}
