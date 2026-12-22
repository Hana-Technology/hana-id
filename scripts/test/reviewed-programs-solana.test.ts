// The upgrade watch on Solana (piece M6c), against the recorded mainnet answers (fixtures/solana-programs.json,
// replayed: never the network). The record passes as recorded; everything hostile fails closed, naming the record and
// the provider: an upgrade, a new authority, a changed config, vault or multisig, the providers disagreeing, a provider
// on another chain, behind or stale. A provider that doesn't answer is "couldn't run" (exit 2), never "unchanged". The
// multisig's transaction index is a notice, never a failure. Plus the record's own Solana rules, offline: the row and
// gate 1's pins, every derived address, the Squads vault, and the hub's words for relay id 1. And the keep tool.
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { REVIEWED_PROGRAMS, SODAX_NETWORKS, SODAX_SOLANA_UPGRADE_PINS, type SodaxSolanaNetwork } from '@hana-id/core/decode';
import { PROGRAMS_EXIT, checkSolanaPrograms, readingsOn, recordNetworkProblems, solanaRecordProblems, solanaRowProblems } from '../lib/reviewed-programs-check.ts';
import { REVIEWED_PROGRAM_RECORD, type EvmStorageRecord, type ReviewedProgramRecord, type SolanaAccountRecord, type SolanaProgramRecord, type SolanaSquadsRecord } from '../lib/reviewed-programs-record.ts';
import { SOLANA_ACCOUNTS_PER_CALL, SOLANA_PROGRAM_DATA_HEAD_BYTES, SOLANA_SYSTEM_PROGRAM, SQUADS_V4_PROGRAM, decodeSolanaAccount, decodeSquadsMultisig, programDataHead, programDataOf, solanaKey, solanaPda, solanaProgramDataOf, squadsVault } from '../lib/solana-program-read.ts';
import { solanaProgramKeepMain } from '../lib/solana-program-keep.ts';
import { ProviderDownError, rpc } from '../lib/program-rpc.ts';
import { SOLANA_FIXTURE, type SolanaRaw, type SolanaStubState, solanaReplay, solanaTestRecord, standInCode } from './solana-programs-fixture.ts';
import { untrusted } from './untrusted-record.ts';

/** The reading of a bridge from Sonic (piece D3) rests on every vault member network's own records, Solana's among them. */
const SONIC_BRIDGE = 'the Sonic-start bridge reading (SODAX_SONIC_BRIDGE_READING)';

// With no program trusted (untrusted-record.ts): every difference below fails, as a record of anyone but Sodax would.
const R = solanaTestRecord(untrusted(REVIEWED_PROGRAM_RECORD));
const [PN, SF] = R.networks.solana.providers.map((p) => new URL(p.url).origin) as [string, string];
const HOST = (o: string) => new URL(o).host;
const NOW_S = Math.max(...Object.values(SOLANA_FIXTURE.providers).map((p) => p.blockTime)) + 1_000;
const NOW = () => new Date(NOW_S * 1000);
const SLOT = Math.min(...Object.values(SOLANA_FIXTURE.providers).map((p) => p.slot));
const sol = R.programs.filter((p): p is SolanaProgramRecord | SolanaAccountRecord | SolanaSquadsRecord => p.kind.startsWith('solana-'));
const prog = (id: string) => sol.find((p): p is SolanaProgramRecord => p.id === id)!;
const acct = (id: string) => sol.find((p): p is SolanaAccountRecord => p.id === id)!;
const AM = prog('sodax-solana-asset-manager');
const CONN = prog('sodax-solana-connection');
const LIMIT = prog('sodax-solana-rate-limit');
const CONFIG = acct('sodax-solana-asset-manager-config');
const CONN_CONFIG = acct('sodax-solana-connection-config');
const LIMIT_STATE = acct('sodax-solana-rate-limit-state');
const USDC_VAULT = acct('sodax-solana-vault-usdc');
const IDL = acct('sodax-solana-asset-manager-interface');
const LIMIT_SOL = acct('sodax-solana-rate-limit-sol');
const LIMIT_USDC = acct('sodax-solana-rate-limit-usdc');
const FEE = acct('sodax-solana-usdc-account-fee');
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MS = sol.find((p): p is SolanaSquadsRecord => p.kind === 'solana-squads')!;
const SQUADS = prog('squads-v4-program');
const ROW = SODAX_NETWORKS.find((n): n is SodaxSolanaNetwork => n.kind === 'solana')!;
const OTHER_KEY = 'So11111111111111111111111111111111111111112';

const run = (tweak?: (s: Record<string, SolanaStubState>) => void, raw?: SolanaRaw, record: ReviewedProgramRecord = R) => {
  const replay = solanaReplay(NOW_S, tweak, raw);
  return checkSolanaPrograms({ fetch: replay.fetch, now: NOW, record, pause: async () => undefined }).then((r) => ({ ...r, seen: replay.seen }));
};
/** Change `address`'s data on `origins` (both by default): `f` gets a copy of the bytes. */
const data =
  (address: string, f: (b: Uint8Array) => void, origins: readonly string[] = [PN, SF]) =>
  (s: Record<string, SolanaStubState>) => {
    for (const o of origins) {
      const a = s[o]!.accounts.get(address)!;
      const b = Uint8Array.from(a.data);
      f(b);
      s[o]!.accounts.set(address, { ...a, data: b });
    }
  };
/** The recorded state's head age: every replayed provider's latest block is 10 s before the clock. */
const fresh = (s: Record<string, SolanaStubState>) => {
  for (const o of [PN, SF]) s[o]!.blockTime = NOW_S - 10;
};
const and =
  (...fs: ((s: Record<string, SolanaStubState>) => void)[]) =>
  (s: Record<string, SolanaStubState>) => {
    for (const f of fs) f(s);
  };
const offsetOf = (hex: string, b: Uint8Array) => Buffer.from(b).indexOf(Buffer.from(hex, 'hex'));

describe('the recorded answers', () => {
  it('pass on both providers, reading only (getGenesisHash, getSlot, getBlockTime, getMultipleAccounts at most ten at a time), with no notice', async () => {
    const r = await run(fresh);
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.notices).toEqual([]);
    expect(r.verdict).toBe('ok');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(0);
    expect(r.at).toEqual({ solana: SLOT });
    expect(new Set(r.seen.map((s) => s.method))).toEqual(new Set(['getGenesisHash', 'getSlot', 'getBlockTime', 'getMultipleAccounts']));
    for (const s of r.seen.filter((x) => x.method === 'getMultipleAccounts')) {
      expect((s.params[0] as string[]).length).toBeLessThanOrEqual(SOLANA_ACCOUNTS_PER_CALL);
      expect(s.params[1]).toEqual({ encoding: 'base64', commitment: 'finalized', minContextSlot: SOLANA_FIXTURE.providers[s.origin]!.slot });
    }
    for (const p of sol) for (const o of [PN, SF]) expect(r.lines.some((l) => l.includes(`${p.name} on Solana via ${HOST(o)} `)), `${p.id} ${o}`).toBe(true);
  });

  it('are the real chain: the recorded program heads are gate 1 pins, the config hashes to its pin, and the real record names the real code hashes', () => {
    const real = REVIEWED_PROGRAM_RECORD.programs.filter((p): p is SolanaProgramRecord => p.kind === 'solana-program');
    for (const o of [PN, SF]) {
      for (const p of real) {
        const a = SOLANA_FIXTURE.providers[o]!.accounts[p.programData]!;
        expect(a.codeSha256, p.id).toBe(p.codeSha256);
        // A frozen program's head keeps its old authority's bytes after the None tag (the loader writes the tag only):
        // the kind, the slot and the tag are held.
        const head = Buffer.from(a.head!, 'base64').toString('hex');
        if (p.upgradeAuthority === null) expect(head.slice(0, 26), p.id).toBe(programDataHead(p.lastDeploySlot, null).slice(0, 26));
        else expect(head, p.id).toBe(programDataHead(p.lastDeploySlot, p.upgradeAuthority));
      }
      expect(bytesToHex(sha256(Buffer.from(SOLANA_FIXTURE.providers[o]!.accounts[ROW.config]!.data!, 'base64')))).toBe(SODAX_SOLANA_UPGRADE_PINS.config.sha256);
    }
    expect(programDataHead(AM.lastDeploySlot, AM.upgradeAuthority)).toBe(SODAX_SOLANA_UPGRADE_PINS.assetManager.head);
    expect(programDataHead(CONN.lastDeploySlot, CONN.upgradeAuthority)).toBe(SODAX_SOLANA_UPGRADE_PINS.connection.head);
  });
});

describe('solana-program: an upgrade, a new authority, other code', () => {
  const slotPlus = (address: string, origins?: readonly string[]) => data(address, (b) => new DataView(b.buffer).setBigUint64(4, new DataView(b.buffer).getBigUint64(4, true) + 1n, true), origins);

  it('an upgrade (the last-deploy slot moves) on both providers fails naming the program (exit 1)', async () => {
    const r = await run(and(fresh, slotPlus(AM.programData)));
    expect(r.verdict).toBe('failed');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    expect(r.failures).toContain(`reviewed-programs ${AM.id}: lastDeploySlot is ${AM.lastDeploySlot + 1} on ${HOST(PN)}, the record says ${AM.lastDeploySlot}`);
    // Since Solana's entries (piece M6d) it carries every entry: Solana's own two, and every one that delivers there;
    // and the reading of a bridge from Sonic (piece D3), which may deliver there too.
    expect(r.affects).toContain(`${AM.id} differs or wasn’t read: it carries ${readingsOn(AM.id).join(', ')}`);
    expect(readingsOn(AM.id)).toEqual(expect.arrayContaining([...REVIEWED_PROGRAMS.map((e) => e.id), SONIC_BRIDGE]));
  });

  it('a new upgrade authority (SetAuthority) fails; so does a frozen program (no authority)', async () => {
    const other = data(CONN.programData, (b) => b.set(solanaKey(OTHER_KEY), 13));
    const r = await run(and(fresh, other));
    expect(r.failures).toContain(`reviewed-programs ${CONN.id}: upgradeAuthority is ${OTHER_KEY} on ${HOST(PN)}, the record says ${CONN.upgradeAuthority}`);
    const frozen = await run(and(fresh, data(LIMIT.programData, (b) => b.fill(0, 12, 45))));
    expect(frozen.failures).toContain(`reviewed-programs ${LIMIT.id}: upgradeAuthority is null on ${HOST(SF)}, the record says ${LIMIT.upgradeAuthority}`);
  });

  it('other code of the same size, or a longer account, fails', async () => {
    const r = await run(and(fresh, data(AM.programData, (b) => (b[1000] = b[1000]! ^ 1))));
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${AM.id}: codeSha256 is `))).toBe(true);
    const longer = await run(
      and(fresh, (s) => {
        for (const o of [PN, SF]) {
          const a = s[o]!.accounts.get(AM.programData)!;
          s[o]!.accounts.set(AM.programData, { ...a, data: Uint8Array.from([...a.data, 0]) });
        }
      }),
    );
    expect(longer.failures).toContain(`reviewed-programs ${AM.id}: size is ${AM.size + 1} on ${HOST(PN)}, the record says ${AM.size}`);
  });

  it('the program pointing at other program data, a program that is gone, or program data that is not the loader’s fails', async () => {
    const repoint = await run(and(fresh, data(AM.program, (b) => b.set(solanaKey(OTHER_KEY), 4))));
    expect(repoint.failures).toContain(`reviewed-programs ${AM.id}: ${HOST(PN)}: ${AM.program} names its code at ${OTHER_KEY}, the record says ${AM.programData}`);
    const gone = await run(and(fresh, (s) => s[SF]!.accounts.set(CONN.program, null)));
    expect(gone.failures).toContain(`reviewed-programs ${CONN.id}: ${HOST(SF)}: ${CONN.program}: no such account`);
    const owner = await run(and(fresh, (s) => s[PN]!.accounts.set(LIMIT.programData, { ...s[PN]!.accounts.get(LIMIT.programData)!, owner: OTHER_KEY })));
    expect(owner.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT.id}: ${HOST(PN)}: ${LIMIT.programData}: not a program-data account`))).toBe(true);
  });

  it("on Sodax's trusted records the same upgrade is a note (exit 0); a disagreement still fails", async () => {
    const trusted = solanaTestRecord(REVIEWED_PROGRAM_RECORD);
    const r = await run(and(fresh, slotPlus(AM.programData)), undefined, trusted);
    expect(r.verdict).toBe('ok');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(0);
    expect(r.trustedNotes).toContain(`reviewed-programs ${AM.id}: lastDeploySlot is ${AM.lastDeploySlot + 1} on ${HOST(PN)}, the record says ${AM.lastDeploySlot}`);
    expect(r.passed).toContain('solana');
    const one = await run(and(fresh, slotPlus(AM.programData, [SF])), undefined, trusted);
    expect(one.verdict).toBe('failed');
    expect(one.failures).toContain(`reviewed-programs ${AM.id}: the two providers disagree (lastDeploySlot: ${AM.lastDeploySlot} on ${HOST(PN)}, ${AM.lastDeploySlot + 1} on ${HOST(SF)})`);
    expect(one.passed).not.toContain('solana');
  });

  it("the Squads v4 program isn't Sodax's: on the real record a change to it still fails, never a note", async () => {
    const trusted = solanaTestRecord(REVIEWED_PROGRAM_RECORD);
    expect(trusted.programs.find((p) => p.id === SQUADS.id)?.trusted).toBeUndefined();
    const r = await run(and(fresh, slotPlus(SQUADS.programData)), undefined, trusted);
    expect(r.verdict).toBe('failed');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    expect(r.failures).toContain(`reviewed-programs squads-v4-program: lastDeploySlot is ${SQUADS.lastDeploySlot + 1} on ${HOST(PN)}, the record says ${SQUADS.lastDeploySlot}`);
    expect(r.trustedNotes).toEqual([]);
    expect(r.passed).not.toContain('solana');
  });

  it('the two providers disagree (one shows an upgrade): fails, exit 1, even though one matches the record', async () => {
    const r = await run(and(fresh, slotPlus(AM.programData, [SF])));
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs ${AM.id}: the two providers disagree (lastDeploySlot: ${AM.lastDeploySlot} on ${HOST(PN)}, ${AM.lastDeploySlot + 1} on ${HOST(SF)})`);
  });
});

describe('solana-account: the configs, the rate-limit state, the vaults', () => {
  it('the asset manager’s config re-pointed to another hub asset manager fails naming the field (and its hash)', async () => {
    const at = offsetOf('60c5681bd1db4e50735c4ca3386005a4ba4937c0', Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[CONFIG.address]!.data!, 'base64'));
    const r = await run(and(fresh, data(CONFIG.address, (b) => (b[at] = 0x61))));
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: fields is {`) && f.includes('"hubAssetManager":"0x61c5681b'))).toBe(true);
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: sha256 is `))).toBe(true);
  });

  it('the connection’s validators or threshold changed fails; its message counter moving does not', async () => {
    const b0 = Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[CONN_CONFIG.address]!.data!, 'base64');
    const thresholdAt = 8 + 32 + 16 + 4 + 2 * 65;
    expect(b0[thresholdAt]).toBe(2);
    const lower = await run(and(fresh, data(CONN_CONFIG.address, (b) => (b[thresholdAt] = 1))));
    expect(lower.failures.some((f) => f.startsWith(`reviewed-programs ${CONN_CONFIG.id}: fields is {`) && f.includes('"threshold":"1"'))).toBe(true);
    const counter = await run(and(fresh, data(CONN_CONFIG.address, (b) => (b[thresholdAt + 1] = b[thresholdAt + 1]! + 7))));
    expect(counter.failures).toEqual([]);
  });

  it('the rate-limit state paused, or re-pointed: fails', async () => {
    const r = await run(and(fresh, data(LIMIT_STATE.address, (b) => (b[8] = 1))));
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT_STATE.id}: fields is {`) && f.includes('"paused":"true"'))).toBe(true);
  });

  it('the USDC vault given a delegate or a close authority fails; its balance moving does not', async () => {
    const delegate = await run(
      and(
        fresh,
        data(USDC_VAULT.address, (b) => {
          b[72] = 1;
          b.set(solanaKey(OTHER_KEY), 76);
        }),
      ),
    );
    expect(delegate.failures.some((f) => f.startsWith(`reviewed-programs ${USDC_VAULT.id}: fields is {`) && f.includes(`"delegate":"${OTHER_KEY}"`))).toBe(true);
    const close = await run(
      and(
        fresh,
        data(USDC_VAULT.address, (b) => {
          b[129] = 1;
          b.set(solanaKey(OTHER_KEY), 133);
        }),
      ),
    );
    expect(close.failures.some((f) => f.includes(`"closeAuthority":"${OTHER_KEY}"`))).toBe(true);
    const balance = await run(and(fresh, data(USDC_VAULT.address, (b) => (b[64] = b[64]! + 1))));
    expect(balance.failures).toEqual([]);
  });

  it('an account gone, of another owner, or out of layout (another discriminator, bytes left over) fails', async () => {
    const gone = await run(and(fresh, (s) => s[PN]!.accounts.set(CONN_CONFIG.address, null)));
    expect(gone.failures).toContain(`reviewed-programs ${CONN_CONFIG.id}: ${HOST(PN)}: ${CONN_CONFIG.address}: no such account`);
    const owner = await run(and(fresh, (s) => s[SF]!.accounts.set(CONFIG.address, { ...s[SF]!.accounts.get(CONFIG.address)!, owner: OTHER_KEY })));
    expect(owner.failures).toContain(`reviewed-programs ${CONFIG.id}: the two providers disagree (owner: ${CONFIG.owner} on ${HOST(PN)}, ${OTHER_KEY} on ${HOST(SF)})`);
    const disc = await run(and(fresh, data(CONFIG.address, (b) => (b[0] = b[0]! ^ 1))));
    expect(disc.failures.some((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: ${HOST(PN)}: ${CONFIG.address}: discriminator `))).toBe(true);
    const tail = await run(and(fresh, data(CONN_CONFIG.address, (b) => (b[b.length - 1] = 1))));
    expect(tail.failures.some((f) => f.includes("bytes after its fields that aren't zero"))).toBe(true);
  });

  it('the two providers disagree on a field: fails, exit 1', async () => {
    const r = await run(and(fresh, data(LIMIT_STATE.address, (b) => (b[8] = 1), [PN])));
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT_STATE.id}: the two providers disagree (fields: `))).toBe(true);
  });

  it('a published interface rewritten, or unreadable: a NOTICE only, the check passes', async () => {
    const r = await run(and(fresh, data(IDL.address, (b) => (b[50] = b[50]! ^ 1))));
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('ok');
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatch(new RegExp(`^reviewed-programs ${IDL.id}: .* has changed since the record \\(sha256 is `, 'u'));
    const gone = await run(and(fresh, (s) => s[SF]!.accounts.set(IDL.address, null)));
    expect(gone.verdict).toBe('ok');
    expect(gone.notices[0]).toContain("couldn't be read");
  });
});

describe('solana-account: each token’s rate limit and the account-creation fee', () => {
  // RateLimitConfig: discriminator, rate_per_second u64 @8, max_available u64 @16, last_updated i64 @24, available u64 @32.
  it('a token’s rate or cap raised fails naming the field; its `available` and `last_updated` moving does not', async () => {
    const rate = await run(and(fresh, data(LIMIT_USDC.address, (b) => (b[8] = b[8]! + 1))));
    expect(rate.verdict).toBe('failed');
    expect(rate.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT_USDC.id}: fields is {`) && f.includes('"ratePerSecond":"'))).toBe(true);
    const cap = await run(and(fresh, data(LIMIT_SOL.address, (b) => (b[20] = b[20]! + 1))));
    expect(cap.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT_SOL.id}: fields is {`) && f.includes('"maxAvailable":"'))).toBe(true);
    const moving = await run(
      and(
        fresh,
        data(LIMIT_USDC.address, (b) => {
          b[24] = b[24]! + 3;
          b[32] = b[32]! + 5;
        }),
      ),
    );
    expect(moving.failures).toEqual([]);
    expect(moving.verdict).toBe('ok');
  });

  it('a limit gone, of another owner, or the providers disagreeing: fails; a provider down: couldn’t run', async () => {
    const gone = await run(and(fresh, (s) => s[PN]!.accounts.set(LIMIT_SOL.address, null)));
    expect(gone.failures).toContain(`reviewed-programs ${LIMIT_SOL.id}: ${HOST(PN)}: ${LIMIT_SOL.address}: no such account`);
    const split = await run(and(fresh, data(LIMIT_SOL.address, (b) => (b[8] = b[8]! + 1), [SF])));
    expect(split.failures.some((f) => f.startsWith(`reviewed-programs ${LIMIT_SOL.id}: the two providers disagree (fields: `))).toBe(true);
    const down = await run(and(fresh, (s) => (s[PN]!.down = true)));
    expect(down.verdict).toBe('unavailable');
    expect(down.failures).toContain(`reviewed-programs ${LIMIT_USDC.id}: only 1 of the 2 providers answered: the check needs both`);
  });

  it('the USDC account-creation fee changed fails (field and hash); the providers disagreeing fails; a provider down: couldn’t run', async () => {
    const fee = await run(and(fresh, data(FEE.address, (b) => (b[40] = b[40]! + 1))));
    expect(fee.verdict).toBe('failed');
    expect(fee.failures.some((f) => f.startsWith(`reviewed-programs ${FEE.id}: fields is {`) && f.includes('"fee":"'))).toBe(true);
    expect(fee.failures.some((f) => f.startsWith(`reviewed-programs ${FEE.id}: sha256 is `))).toBe(true);
    const split = await run(and(fresh, data(FEE.address, (b) => (b[40] = b[40]! + 1), [PN])));
    expect(split.failures.some((f) => f.startsWith(`reviewed-programs ${FEE.id}: the two providers disagree (`))).toBe(true);
    const down = await run(and(fresh, (s) => (s[SF]!.down = true)));
    expect(down.failures).toContain(`reviewed-programs ${FEE.id}: only 1 of the 2 providers answered: the check needs both`);
  });
});

describe('solana-squads: the multisig', () => {
  const at = (hex: string) => offsetOf(hex, Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[MS.multisig]!.data!, 'base64'));
  const THRESHOLD = 8 + 32 + 32;
  const INDEX = THRESHOLD + 2 + 4;

  it('a lower threshold, a time lock, a member’s permissions or a config authority changed fails', async () => {
    const lower = await run(and(fresh, data(MS.multisig, (b) => (b[THRESHOLD] = 1))));
    expect(lower.failures).toContain(`reviewed-programs ${MS.id}: threshold is 1 on ${HOST(PN)}, the record says 2`);
    const lock = await run(and(fresh, data(MS.multisig, (b) => (b[THRESHOLD + 2] = 60))));
    expect(lock.failures).toContain(`reviewed-programs ${MS.id}: timeLock is 60 on ${HOST(PN)}, the record says 0`);
    const member = await run(and(fresh, data(MS.multisig, (b) => b.set(solanaKey(OTHER_KEY), at(bytesToHex(solanaKey(MS.members[1]!.member)))))));
    expect(member.failures.some((f) => f.startsWith(`reviewed-programs ${MS.id}: members is `) && f.includes(OTHER_KEY))).toBe(true);
    const authority = await run(and(fresh, data(MS.multisig, (b) => b.set(solanaKey(OTHER_KEY), 40))));
    expect(authority.failures).toContain(`reviewed-programs ${MS.id}: configAuthority is ${OTHER_KEY} on ${HOST(PN)}, the record says null`);
  });

  it('the transaction index moved: a NOTICE naming the multisig, the old and new index, where to look and the edit; the check passes', async () => {
    const r = await run(and(fresh, data(MS.multisig, (b) => (b[INDEX] = 44))));
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('ok');
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toContain(`${MS.id}: the transaction index (one more per proposal) of the Squads multisig ${MS.multisig} on Solana has moved since the record: it was 42, it is 44`);
    expect(r.notices[0]).toContain(`https://app.squads.so/squads/${MS.multisig}/transactions`);
    expect(r.notices[0]).toContain('change `transactionIndex: 42` in the sodax-solana-multisig entry to `transactionIndex: 44`');
  });

  it('the index lower than the record, or the providers disagreeing on it: a notice, not a failure', async () => {
    const lower = await run(and(fresh, data(MS.multisig, (b) => (b[INDEX] = 41))));
    expect(lower.verdict).toBe('ok');
    expect(lower.notices[0]).toContain('is lower than the record');
    const split = await run(and(fresh, data(MS.multisig, (b) => (b[INDEX] = 43), [SF])));
    expect(split.verdict).toBe('ok');
    expect(split.notices[0]).toContain('the two providers disagree on the transaction index');
  });

  it('the two providers disagree on the members: fails, exit 1', async () => {
    const r = await run(and(fresh, data(MS.multisig, (b) => (b[at(bytesToHex(solanaKey(MS.members[0]!.member))) + 32] = 1), [SF])));
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.startsWith(`reviewed-programs ${MS.id}: the two providers disagree (members: `))).toBe(true);
  });
});

describe('solana-program: the Squads v4 program the multisig runs on (frozen)', () => {
  const unfrozen = (origins?: readonly string[]) => data(SQUADS.programData, (b) => ((b[12] = 1), b.set(solanaKey(OTHER_KEY), 13)), origins);

  it('is recorded from the real chain: Squads v4, frozen, owner of the multisig; the recorded answers pass', async () => {
    expect(SQUADS).toMatchObject({ program: SQUADS_V4_PROGRAM, upgradeAuthority: null, lastDeploySlot: 302_582_236, size: 1_470_461 });
    for (const o of [PN, SF]) {
      expect(SOLANA_FIXTURE.providers[o]!.accounts[MS.multisig]!.owner).toBe(SQUADS_V4_PROGRAM);
      // The None tag, then the old authority's bytes the loader left: read as no authority.
      expect(Buffer.from(SOLANA_FIXTURE.providers[o]!.accounts[SQUADS.programData]!.head!, 'base64')[12]).toBe(0);
    }
    const r = await run(fresh);
    expect(r.failures).toEqual([]);
    for (const o of [PN, SF]) expect(r.lines.some((l) => l.includes(`${SQUADS.name} on Solana via ${HOST(o)} `) && l.includes('"upgradeAuthority":null'))).toBe(true);
  });

  it('given an upgrade authority again, or redeployed (the slot moves), or other code: fails naming it (exit 1)', async () => {
    const authority = await run(and(fresh, unfrozen()));
    expect(PROGRAMS_EXIT[authority.verdict]).toBe(1);
    expect(authority.failures).toContain(`reviewed-programs ${SQUADS.id}: upgradeAuthority is ${OTHER_KEY} on ${HOST(PN)}, the record says null`);
    expect(authority.affects.some((a) => a.startsWith(`${SQUADS.id} differs or wasn’t read: it carries `))).toBe(true);
    const redeployed = await run(and(fresh, data(SQUADS.programData, (b) => new DataView(b.buffer).setBigUint64(4, BigInt(SQUADS.lastDeploySlot + 1), true))));
    expect(PROGRAMS_EXIT[redeployed.verdict]).toBe(1);
    expect(redeployed.failures).toContain(`reviewed-programs ${SQUADS.id}: lastDeploySlot is ${SQUADS.lastDeploySlot + 1} on ${HOST(PN)}, the record says ${SQUADS.lastDeploySlot}`);
    const code = await run(and(fresh, data(SQUADS.programData, (b) => (b[5000] = b[5000]! ^ 1))));
    expect(PROGRAMS_EXIT[code.verdict]).toBe(1);
    expect(code.failures.some((f) => f.startsWith(`reviewed-programs ${SQUADS.id}: codeSha256 is `))).toBe(true);
  });

  it('the program or its program data missing, the program pointing elsewhere, or program data not the loader’s: fails (exit 1)', async () => {
    const noProgram = await run(and(fresh, (s) => s[PN]!.accounts.set(SQUADS.program, null)));
    expect(PROGRAMS_EXIT[noProgram.verdict]).toBe(1);
    expect(noProgram.failures).toContain(`reviewed-programs ${SQUADS.id}: ${HOST(PN)}: ${SQUADS.program}: no such account`);
    const noData = await run(and(fresh, (s) => s[SF]!.accounts.set(SQUADS.programData, null)));
    expect(PROGRAMS_EXIT[noData.verdict]).toBe(1);
    expect(noData.failures).toContain(`reviewed-programs ${SQUADS.id}: ${HOST(SF)}: ${SQUADS.programData}: no such account`);
    const repoint = await run(and(fresh, data(SQUADS.program, (b) => b.set(solanaKey(OTHER_KEY), 4))));
    expect(repoint.failures).toContain(`reviewed-programs ${SQUADS.id}: ${HOST(PN)}: ${SQUADS.program} names its code at ${OTHER_KEY}, the record says ${SQUADS.programData}`);
    const owner = await run(and(fresh, (s) => s[SF]!.accounts.set(SQUADS.programData, { ...s[SF]!.accounts.get(SQUADS.programData)!, owner: OTHER_KEY })));
    expect(owner.failures.some((f) => f.startsWith(`reviewed-programs ${SQUADS.id}: ${HOST(SF)}: ${SQUADS.programData}: not a program-data account`))).toBe(true);
  });

  it('one provider lying (it shows an authority, or other code) while the other matches the record: fails, exit 1', async () => {
    const r = await run(and(fresh, unfrozen([SF])));
    expect(PROGRAMS_EXIT[r.verdict]).toBe(1);
    expect(r.failures).toContain(`reviewed-programs ${SQUADS.id}: the two providers disagree (upgradeAuthority: null on ${HOST(PN)}, ${OTHER_KEY} on ${HOST(SF)})`);
    const code = await run(and(fresh, data(SQUADS.programData, (b) => (b[b.length - 1] = b[b.length - 1]! ^ 1), [PN])));
    expect(PROGRAMS_EXIT[code.verdict]).toBe(1);
    expect(code.failures.some((f) => f.startsWith(`reviewed-programs ${SQUADS.id}: the two providers disagree (codeSha256: `))).toBe(true);
  });

  it('a provider unavailable: couldn’t run (exit 2), never "unchanged"; with a change on the other, exit 1', async () => {
    const down = await run(and(fresh, (s) => (s[PN]!.down = true)));
    expect(PROGRAMS_EXIT[down.verdict]).toBe(2);
    expect(down.failures).toContain(`reviewed-programs ${SQUADS.id}: only 1 of the 2 providers answered: the check needs both`);
    expect(down.affects).toContain(`${SQUADS.id} wasn’t checked: a provider didn’t answer: it carries ${readingsOn(SQUADS.id).join(', ')}`);
    expect(readingsOn(SQUADS.id)).toEqual(expect.arrayContaining([...REVIEWED_PROGRAMS.filter((e) => e.code.includes(SQUADS.id)).map((e) => e.id), SONIC_BRIDGE]));
    const both = await run(and(fresh, (s) => (s[PN]!.down = true), unfrozen([SF])));
    expect(PROGRAMS_EXIT[both.verdict]).toBe(1);
  });
});

describe('the network: genesis, freshness, the two providers', () => {
  it('a provider on another chain (another genesis hash) fails, every record affected', async () => {
    const r = await run(and(fresh, (s) => (s[SF]!.genesisHash = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')));
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs Solana: ${HOST(SF)} is on the chain of genesis EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG, the record says Solana (${R.networks.solana.genesisHash})`);
    expect(r.affects).toHaveLength(sol.length);
    expect(r.at).toEqual({});
  });

  it('one provider down (unreachable, HTTP 503 twice, a JSON-RPC error twice, a timeout): the check couldn’t run, exit 2, never "unchanged"', async () => {
    const down = await run(and(fresh, (s) => (s[SF]!.down = true)));
    expect(down.verdict).toBe('unavailable');
    expect(PROGRAMS_EXIT[down.verdict]).toBe(2);
    expect(down.down).toEqual([`${HOST(SF)} (Solana)`]);
    expect(down.at).toEqual({});
    expect(down.failures.filter((f) => f.startsWith(`reviewed-programs ${AM.id}:`))).toEqual([`reviewed-programs ${AM.id}: only 1 of the 2 providers answered: the check needs both`]);
    for (const answer of [() => new Response('busy', { status: 503 }), () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'busy' } }), { status: 200 })]) {
      const r = await run(fresh, (o, m) => (o === PN && m === 'getMultipleAccounts' ? answer() : undefined));
      expect(r.verdict).toBe('unavailable');
      expect(r.down).toEqual([`${HOST(PN)} (Solana)`]);
    }
    const timeout = await run(fresh, (o, m) => {
      if (o === SF && m === 'getSlot') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return undefined;
    });
    expect(timeout.verdict).toBe('unavailable');
  });

  it('a provider down and another program changed: the change decides, exit 1', async () => {
    const r = await run(and(fresh, (s) => (s[SF]!.down = true), data(AM.programData, (b) => (b[4] = b[4]! + 1), [PN])));
    expect(r.verdict).toBe('failed');
  });

  it('a stale or a future head, providers far apart, or an answer older than the head fails', async () => {
    const stale = await run((s) => {
      fresh(s);
      s[PN]!.blockTime = NOW_S - 400;
    });
    expect(stale.failures).toContain(`reviewed-programs Solana: ${HOST(PN)}'s latest finalized slot ${SOLANA_FIXTURE.providers[PN]!.slot} is 400 s old (more than 300 s): the provider may be stuck`);
    expect(stale.verdict).toBe('failed');
    const future = await run((s) => {
      fresh(s);
      s[SF]!.blockTime = NOW_S + 400;
    });
    expect(future.failures.some((f) => f.endsWith('s in the future: the answer is out of shape'))).toBe(true);
    const apart = await run((s) => {
      fresh(s);
      s[SF]!.slot += 1_000;
      s[SF]!.answerSlot += 1_000;
    });
    expect(apart.failures.some((f) => f.startsWith("reviewed-programs Solana: the providers' latest finalized slots are "))).toBe(true);
    const old = await run((s) => {
      fresh(s);
      s[PN]!.answerSlot = s[PN]!.slot - 1;
    });
    expect(old.failures.some((f) => f.includes('older than its latest finalized'))).toBe(true);
    expect(old.verdict).toBe('failed');
  });

  it('a malformed answer (data not base64, a size that isn’t the data’s, too few accounts) fails, never read as a value', async () => {
    const sizes = await run(fresh, (o, m, params) => {
      if (o !== PN || m !== 'getMultipleAccounts') return undefined;
      return { result: { context: { slot: SOLANA_FIXTURE.providers[PN]!.slot }, value: (params[0] as string[]).slice(1).map(() => null) } };
    });
    expect(sizes.failures.some((f) => f.includes('accounts for the'))).toBe(true);
    expect(sizes.verdict).toBe('failed');
  });
});

describe('the network: what one provider’s answer must be', () => {
  it('a body that stops arriving is the provider not answering (exit 2), asked twice, never read as an empty answer', async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { status: 200 });
    let asked = 0;
    const io = {
      fetch: (async () => {
        asked++;
        return broken();
      }) as unknown as typeof fetch,
      pause: async () => undefined,
    };
    const e = await rpc(io, PN, 'getSlot', []).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderDownError);
    expect((e as Error).message).not.toContain('an empty answer');
    expect((e as Error).message).toBe(`${HOST(PN)} getSlot: unreachable while answering`);
    expect(asked).toBe(2);
    const r = await run(fresh, (o, m) => (o === SF && m === 'getMultipleAccounts' ? broken() : undefined));
    expect(r.verdict).toBe('unavailable');
    expect(PROGRAMS_EXIT[r.verdict]).toBe(2);
    expect(r.down).toEqual([`${HOST(SF)} (Solana)`]);
    expect(r.failures.some((f) => f.includes('an empty answer'))).toBe(false);
  });

  it('one provider’s batches far apart in slots fails (one snapshot, not a mix)', async () => {
    let calls = 0;
    let states: Record<string, SolanaStubState> = {};
    const r = await run(
      (s) => {
        fresh(s);
        states = s;
      },
      (o, m) => {
        if (o === PN && m === 'getMultipleAccounts' && ++calls === 2) states[PN]!.answerSlot += 1_000;
        return undefined;
      },
    );
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs Solana: ${HOST(PN)} answered from slots 1000 apart (${SOLANA_FIXTURE.providers[PN]!.slot} to ${SOLANA_FIXTURE.providers[PN]!.slot + 1_000}; at most ${R.networks.solana.maxHeightGap})`);
  });

  it('the two providers’ answers far apart in slots (their heads close) fails', async () => {
    const r = await run((s) => {
      fresh(s);
      s[SF]!.answerSlot = s[SF]!.slot + 1_000;
    });
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.startsWith('reviewed-programs Solana: the providers answered from slots ') && f.endsWith('one is behind'))).toBe(true);
    expect(r.at).toEqual({});
  });

  it('an account whose stated size isn’t its data’s fails, never compared', async () => {
    const r = await run(fresh, (o, m, params) => {
      if (o !== PN || m !== 'getMultipleAccounts') return undefined;
      const asked = params[0] as string[];
      const acc = SOLANA_FIXTURE.providers[PN]!.accounts;
      return {
        result: {
          context: { slot: SOLANA_FIXTURE.providers[PN]!.slot },
          value: asked.map((a) => {
            const b = acc[a]?.data === undefined ? standInCode(a, 50) : Buffer.from(acc[a]!.data!, 'base64');
            return { data: [Buffer.from(b).toString('base64'), 'base64'], executable: false, lamports: 1, owner: SOLANA_SYSTEM_PROGRAM, rentEpoch: 0, space: b.length + 1 };
          }),
        },
      };
    });
    expect(r.verdict).toBe('failed');
    expect(r.failures.some((f) => f.includes('bytes for an account of'))).toBe(true);
  });

  it('a multisig not owned by Squads v4 fails, though its bytes are the same', async () => {
    const r = await run(and(fresh, (s) => s[PN]!.accounts.set(MS.multisig, { ...s[PN]!.accounts.get(MS.multisig)!, owner: OTHER_KEY })));
    expect(r.verdict).toBe('failed');
    expect(r.failures).toContain(`reviewed-programs ${MS.id}: ${HOST(PN)}: ${MS.multisig}: not a Squads v4 multisig (owner ${OTHER_KEY})`);
  });
});

describe('the record’s own Solana rules (offline)', () => {
  const withProgram = (id: string, change: Partial<SolanaProgramRecord>): ReviewedProgramRecord => ({ ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === id ? ({ ...p, ...change } as typeof p) : p)) });
  const withAccount = (id: string, change: (p: SolanaAccountRecord) => SolanaAccountRecord): ReviewedProgramRecord => ({ ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === id ? change(p as SolanaAccountRecord) : p)) });

  it('the real record has none, and holds every Solana record the plan’s table names', () => {
    expect(recordNetworkProblems(REVIEWED_PROGRAM_RECORD)).toEqual([]);
    const count = (kind: string) => sol.filter((p) => p.kind === kind).length;
    expect([count('solana-program'), count('solana-account'), count('solana-squads')]).toEqual([4, 11, 1]);
    expect(sol.filter((p) => p.kind === 'solana-account').map((p) => (p as SolanaAccountRecord).layout).sort()).toEqual([
      'anchor-idl',
      'anchor-idl',
      'anchor-idl',
      'sodax-asset-manager-config',
      'sodax-connection-config',
      'sodax-rate-limit-config',
      'sodax-rate-limit-config',
      'sodax-rate-limit-state',
      'sodax-token-account-fee',
      'sodax-vault-native',
      'token-account',
    ]);
  });

  it('the record and gate 1’s pins agree; a test fails if they ever differ (an upgrade recorded without a new pin, or a pin without the record)', () => {
    const upgraded = withProgram(AM.id, { lastDeploySlot: AM.lastDeploySlot + 1 });
    expect(recordNetworkProblems(upgraded).some((p) => p.startsWith(`reviewed-programs ${AM.id}: the record (last deployed in slot ${AM.lastDeploySlot + 1}`) && p.includes("isn't gate 1's pin"))).toBe(true);
    const resized = withProgram(CONN.id, { size: CONN.size + 8 });
    expect(recordNetworkProblems(resized).some((p) => p.startsWith(`reviewed-programs ${CONN.id}: the record`))).toBe(true);
    const reauthorised = withProgram(AM.id, { upgradeAuthority: OTHER_KEY });
    expect(recordNetworkProblems(reauthorised).some((p) => p.startsWith(`reviewed-programs ${AM.id}: the record`))).toBe(true);
    const config = withAccount(CONFIG.id, (p) => ({ ...p, sha256: '00'.repeat(32) }));
    expect(recordNetworkProblems(config)).toContain(`reviewed-programs ${CONFIG.id}: its owner, size or sha256 isn't gate 1's pin (${ROW.assetManager.program}, ${SODAX_SOLANA_UPGRADE_PINS.config.size} bytes, ${SODAX_SOLANA_UPGRADE_PINS.config.sha256})`);
    // And the other way: a new pin in core with the old record.
    const newPin = { ...SODAX_SOLANA_UPGRADE_PINS, assetManager: { ...SODAX_SOLANA_UPGRADE_PINS.assetManager, head: programDataHead(AM.lastDeploySlot + 5, AM.upgradeAuthority) } };
    expect(solanaRowProblems(REVIEWED_PROGRAM_RECORD, 'solana', ROW, newPin).some((p) => p.startsWith(`reviewed-programs ${AM.id}: the record`))).toBe(true);
    expect(solanaRowProblems(REVIEWED_PROGRAM_RECORD, 'solana', ROW)).toEqual([]);
  });

  it('the Squads vault is derived offline: a recorded vault the multisig doesn’t make fails, and so does an authority that is no recorded vault', () => {
    expect(squadsVault(MS.multisig, 0)).toBe(MS.vaults[0]!.address);
    const wrongVault: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === MS.id ? { ...MS, vaults: [{ index: 1, address: MS.vaults[0]!.address }] } : p)) };
    expect(solanaRecordProblems(wrongVault)).toContain(`reviewed-programs ${MS.id}: its vault 1 derives to ${squadsVault(MS.multisig, 1)}, not ${MS.vaults[0]!.address}: the multisig or the vault is wrong`);
    const otherMultisig: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === MS.id ? { ...MS, multisig: OTHER_KEY } : p)) };
    expect(recordNetworkProblems(otherMultisig).some((p) => p.startsWith(`reviewed-programs ${MS.id}: its vault 0 derives to `))).toBe(true);
    const plainKey = withProgram(LIMIT.id, { upgradeAuthority: OTHER_KEY });
    expect(recordNetworkProblems(plainKey)).toContain(`reviewed-programs ${LIMIT.id}: its upgrade authority ${OTHER_KEY} is no recorded multisig vault on "solana"`);
    const fewer: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === MS.id ? { ...MS, threshold: 4 } : p)) };
    expect(solanaRecordProblems(fewer)).toContain(`reviewed-programs ${MS.id}: threshold 4 isn't between 1 and its 3 members`);
  });

  it('every account is where its seeds put it, and holds what the row says', () => {
    expect(solanaProgramDataOf(ROW.assetManager.program)).toBe(ROW.assetManager.programData);
    expect(solanaPda(['config-seed'], ROW.assetManager.program)).toBe(ROW.config);
    expect(solanaPda(['config'], ROW.connection.program)).toBe(ROW.connection.config);
    expect(solanaPda(['vault_native'], ROW.assetManager.program)).toBe(ROW.nativeVault);
    const vault = withAccount(USDC_VAULT.id, (p) => ({ ...p, fields: { ...p.fields, owner: OTHER_KEY } }));
    expect(recordNetworkProblems(vault).some((p) => p.startsWith(`reviewed-programs ${USDC_VAULT.id}: it isn't recorded as a classic token account`))).toBe(true);
    const hub = withAccount(CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, hubAssetManager: `0x${'11'.repeat(20)}` } }));
    expect(recordNetworkProblems(hub).some((p) => p.startsWith(`reviewed-programs ${CONFIG.id}: hubAssetManager `))).toBe(true);
    const relay = withAccount(CONN_CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, chainId: '2' } }));
    expect(recordNetworkProblems(relay)).toContain(`reviewed-programs ${CONN_CONFIG.id}: chainId isn't recorded as Solana's relay id 1`);
    const limit = withAccount(CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, rateLimitProgram: '2VyyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXDtsk'.replace(/X/gu, '1') } }));
    expect(recordNetworkProblems(limit).some((p) => p.includes("its rate-limit program") && p.includes("aren't both recorded"))).toBe(true);
    const noConfig: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.id !== CONN_CONFIG.id) };
    expect(recordNetworkProblems(noConfig)).toContain(`reviewed-programs Solana: Sodax's connection's config ${ROW.connection.config} isn't recorded (a compared solana-account of layout sodax-connection-config)`);
  });

  it('the config’s owner and the connection’s admin must each be a recorded multisig vault', () => {
    const owner = withAccount(CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, owner: OTHER_KEY } }));
    expect(recordNetworkProblems(owner)).toContain(`reviewed-programs ${CONFIG.id}: its owner ${OTHER_KEY} is no recorded multisig vault`);
    const admin = withAccount(CONN_CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, admin: OTHER_KEY } }));
    expect(recordNetworkProblems(admin)).toContain(`reviewed-programs ${CONN_CONFIG.id}: its admin ${OTHER_KEY} is no recorded multisig vault`);
  });

  it('the USDC vault must be a classic token account of the config’s, of its mint, with no delegate and no close authority', () => {
    const shape = `reviewed-programs ${USDC_VAULT.id}: it isn't recorded as a classic token account of ${USDC_MINT}, owned by the config ${ROW.config}, with no delegate and no close authority`;
    const changes: ((p: SolanaAccountRecord) => SolanaAccountRecord)[] = [
      (p) => ({ ...p, owner: OTHER_KEY }),
      (p) => ({ ...p, fields: { ...p.fields, mint: OTHER_KEY } }),
      (p) => ({ ...p, fields: { ...p.fields, owner: OTHER_KEY } }),
      (p) => ({ ...p, fields: { ...p.fields, delegate: OTHER_KEY } }),
      (p) => ({ ...p, fields: { ...p.fields, closeAuthority: OTHER_KEY } }),
    ];
    for (const change of changes) expect(recordNetworkProblems(withAccount(USDC_VAULT.id, change))).toContain(shape);
  });

  it('the row’s addresses must derive from their seeds (the record side; core derives them too, sodax-solana-deposit.test.ts)', () => {
    const cases: [Partial<SodaxSolanaNetwork>, string][] = [
      [{ nativeVault: OTHER_KEY }, `the SOL vault (seed vault_native) derives to ${ROW.nativeVault}`],
      [{ config: OTHER_KEY }, `the asset manager's config (seed config-seed) derives to ${ROW.config}`],
      [{ connection: { ...ROW.connection, config: OTHER_KEY } }, `the connection's config (seed config) derives to ${ROW.connection.config}`],
      [{ assetManager: { ...ROW.assetManager, programData: OTHER_KEY } }, `the asset manager's program data derives to ${ROW.assetManager.programData}`],
      [{ tokenVaults: { [USDC_MINT]: OTHER_KEY } }, `the token vault of ${USDC_MINT} (seeds vault_seed and the mint) derives to ${ROW.tokenVaults[USDC_MINT]}`],
    ];
    for (const [change, what] of cases) expect(solanaRowProblems(REVIEWED_PROGRAM_RECORD, 'solana', { ...ROW, ...change }, SODAX_SOLANA_UPGRADE_PINS)).toContain(`reviewed-programs Solana: ${what}, but Sodax's row names ${OTHER_KEY}`);
  });

  it('each token’s rate limit and each mint’s account-creation fee must be recorded where its seeds put it, of the right owner and token', () => {
    const noLimit: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.id !== LIMIT_SOL.id) };
    expect(recordNetworkProblems(noLimit)).toContain(`reviewed-programs Solana: Sodax's rate limit of SOL (seeds rate_limit and the token) ${LIMIT_SOL.address} isn't recorded (a compared solana-account of layout sodax-rate-limit-config)`);
    const otherToken = withAccount(LIMIT_USDC.id, (p) => ({ ...p, fields: { ...p.fields, tokenMint: OTHER_KEY } }));
    expect(recordNetworkProblems(otherToken)).toContain(`reviewed-programs ${LIMIT_USDC.id}: it isn't recorded as the rate limit of ${USDC_MINT} (seeds rate_limit and the token), owned by ${LIMIT.program} and initialized`);
    const otherOwner = withAccount(LIMIT_SOL.id, (p) => ({ ...p, owner: OTHER_KEY }));
    expect(recordNetworkProblems(otherOwner).some((p) => p.startsWith(`reviewed-programs ${LIMIT_SOL.id}: it isn't recorded as the rate limit of SOL`))).toBe(true);
    const off = withAccount(LIMIT_SOL.id, (p) => ({ ...p, fields: { ...p.fields, isInitialized: 'false' } }));
    expect(recordNetworkProblems(off).some((p) => p.startsWith(`reviewed-programs ${LIMIT_SOL.id}: it isn't recorded as the rate limit of SOL`))).toBe(true);
    const noFee: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.id !== FEE.id) };
    expect(recordNetworkProblems(noFee)).toContain(`reviewed-programs Solana: Sodax's account-creation fee of ${USDC_MINT} ${FEE.address} isn't recorded (a compared solana-account of layout sodax-token-account-fee)`);
    const feeToken = withAccount(FEE.id, (p) => ({ ...p, fields: { ...p.fields, token: OTHER_KEY } }));
    expect(recordNetworkProblems(feeToken)).toContain(`reviewed-programs ${FEE.id}: it isn't recorded as the asset manager's account-creation fee of ${USDC_MINT}`);
    // A limit made notice-only is no longer a compared record: it counts as missing.
    const quiet = withAccount(LIMIT_USDC.id, (p) => ({ ...p, notice: 'a limit' }));
    expect(recordNetworkProblems(quiet).some((p) => p.includes(`${LIMIT_USDC.address} isn't recorded`))).toBe(true);
  });

  it('only a published interface may be notice-only: a notice on any other account is a record problem', () => {
    for (const id of [CONFIG.id, USDC_VAULT.id, LIMIT_STATE.id, FEE.id]) {
      const r = withAccount(id, (p) => ({ ...p, notice: 'nothing to see' }));
      const layout = (r.programs.find((p) => p.id === id) as SolanaAccountRecord).layout;
      expect(solanaRecordProblems(r)).toContain(`reviewed-programs ${id}: only a published interface (layout anchor-idl) may be notice-only; a ${layout} account is compared`);
    }
    expect(solanaRecordProblems(REVIEWED_PROGRAM_RECORD)).toEqual([]);
  });

  it('a record on another genesis hash, or none for Solana, fails', () => {
    const other = { ...REVIEWED_PROGRAM_RECORD, networks: { ...REVIEWED_PROGRAM_RECORD.networks, solana: { ...REVIEWED_PROGRAM_RECORD.networks.solana, genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' } } };
    expect(recordNetworkProblems(other).some((p) => p.startsWith('reviewed-programs Solana: keyed "solana" on Solana genesis "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"'))).toBe(true);
    const { solana: _gone, ...rest } = REVIEWED_PROGRAM_RECORD.networks;
    expect(recordNetworkProblems({ ...REVIEWED_PROGRAM_RECORD, networks: rest })).toContain('reviewed-programs: the record has no network for Sodax\'s Solana ("solana")');
  });

  it('the hub’s words for relay id 1: the relay mode, the spoke asset manager (the program id), each hub asset at its key’s slot, the validator set', () => {
    const settings = REVIEWED_PROGRAM_RECORD.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-hub-asset-manager-settings')!;
    const without = (label: string, value?: string): ReviewedProgramRecord => ({
      ...REVIEWED_PROGRAM_RECORD,
      programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === settings.id ? { ...settings, words: value === undefined ? settings.words.filter((w) => w.label !== label) : settings.words.map((w) => (w.label === label ? { ...w, value } : w)) } : p)),
    });
    expect(recordNetworkProblems(without('relayMode[1]'))).toContain(`reviewed-programs ${settings.id}: no relayMode[1] word for Sodax's Solana`);
    expect(recordNetworkProblems(without('spokeAssetManager[1] data 0', `0x${'22'.repeat(32)}`))).toContain(`reviewed-programs ${settings.id}: spokeAssetManager[1]: spokeAssetManager[1] data 0 isn't recorded as the program id ${ROW.assetManager.program} (32 bytes) at its own slot`);
    expect(recordNetworkProblems(without('assets[1][SOL]', `0x${'00'.repeat(12)}${'33'.repeat(20)}`))).toContain(`reviewed-programs ${settings.id}: no assets[1][SOL] word at its key's slot names the hub asset 0x0c09e69a4528945de6d16c7E469deA6996Fdf636`);
    const validators = REVIEWED_PROGRAM_RECORD.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-message-validators-sonic')!;
    const noSet: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.filter((w) => !w.label.startsWith('perChain[1] ')) } : p)) };
    expect(recordNetworkProblems(noSet)).toContain(`reviewed-programs ${validators.id}: no validator set for Sodax's Solana (perChain[1])`);
  });

  it('the Squads v4 program must be recorded beside a multisig; only it may answer to no recorded vault', () => {
    const without: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.id !== SQUADS.id) };
    expect(solanaRecordProblems(without)).toContain(`reviewed-programs ${MS.id}: the Squads v4 program ${SQUADS_V4_PROGRAM} it runs on isn't recorded on "solana" (a compared solana-program: its code and upgrade authority)`);
    const elsewhere = withProgram(SQUADS.id, { program: OTHER_KEY });
    expect(solanaRecordProblems(elsewhere).some((p) => p.startsWith(`reviewed-programs ${MS.id}: the Squads v4 program `))).toBe(true);
    expect(recordNetworkProblems(withProgram(SQUADS.id, { programData: OTHER_KEY }))).toContain(`reviewed-programs ${SQUADS.id}: ${SQUADS_V4_PROGRAM}'s program data derives to ${SQUADS.programData}, not ${OTHER_KEY}`);
    // On another network key it isn't beside the multisig.
    expect(solanaRecordProblems(withProgram(SQUADS.id, { network: 'sui' }))).toContain(`reviewed-programs ${MS.id}: the Squads v4 program ${SQUADS_V4_PROGRAM} it runs on isn't recorded on "solana" (a compared solana-program: its code and upgrade authority)`);
    // Squads' program must be recorded frozen, never with an authority (Sodax's vault included); Sodax's programs
    // must answer to the vault.
    for (const authority of [OTHER_KEY, MS.vaults[0]!.address]) {
      expect(recordNetworkProblems(withProgram(SQUADS.id, { upgradeAuthority: authority }))).toContain(`reviewed-programs ${SQUADS.id}: the Squads v4 program is recorded with the upgrade authority ${authority}: it must be recorded frozen (none), as read`);
    }
    expect(recordNetworkProblems(withProgram(LIMIT.id, { upgradeAuthority: null }))).toContain(`reviewed-programs ${LIMIT.id}: its upgrade authority none is no recorded multisig vault on "solana"`);
  });

  it('each of the connection’s validator keys is, as an address, a hub validator for relay id 1 recorded on Sonic', () => {
    const keys = CONN_CONFIG.fields.validators!.split(' ');
    const addressOf = (k: string) => `0x${bytesToHex(keccak_256(Buffer.from(k.slice(4), 'hex')).subarray(12))}`;
    expect(keys.map(addressOf)).toEqual(['0xdcade7fa0ab482a7e6de2eb2d8f7b1ed9174b7c1', '0x711572af5a92bdafc97c65ea3f6b2619703038a2']);
    const validators = REVIEWED_PROGRAM_RECORD.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-message-validators-sonic')!;
    for (const a of keys.map(addressOf)) expect(validators.words.some((w) => w.label.startsWith('perChain[1] validators[') && w.value.endsWith(a.slice(2)))).toBe(true);
    const withKeys = (v: string, threshold = CONN_CONFIG.fields.threshold!) => withAccount(CONN_CONFIG.id, (p) => ({ ...p, fields: { ...p.fields, validators: v, threshold } }));
    const stranger = `0x04${'ab'.repeat(64)}`;
    expect(recordNetworkProblems(withKeys(`${keys[0]} ${stranger}`))).toContain(
      `reviewed-programs ${CONN_CONFIG.id}: the validator key ${stranger.slice(0, 12)}… is the address ${addressOf(stranger)}, which isn't one of the hub's validators for relay id 1 recorded on Sonic (0xdcade7fa0ab482a7e6de2eb2d8f7b1ed9174b7c1, 0x711572af5a92bdafc97c65ea3f6b2619703038a2, 0xbd487bb6e3628e6ebc4f3526de20b3091f87a69a)`,
    );
    expect(recordNetworkProblems(withKeys(`${keys[0]} 0x02${'ab'.repeat(32)}`))).toContain(`reviewed-programs ${CONN_CONFIG.id}: the validator key 0x02${'ab'.repeat(32)} isn't an uncompressed secp256k1 key (65 bytes, 0x04 first)`);
    expect(recordNetworkProblems(withKeys(`${keys[0]} ${keys[0]}`))).toContain(`reviewed-programs ${CONN_CONFIG.id}: the validator ${addressOf(keys[0]!)} is recorded twice`);
    expect(recordNetworkProblems(withKeys(keys.join(' '), '3'))).toContain(`reviewed-programs ${CONN_CONFIG.id}: threshold 3 isn't between 1 and its 2 validators`);
    expect(recordNetworkProblems(withKeys(keys.join(' '), '0'))).toContain(`reviewed-programs ${CONN_CONFIG.id}: threshold 0 isn't between 1 and its 2 validators`);
    expect(recordNetworkProblems(withKeys('none'))).toContain(`reviewed-programs ${CONN_CONFIG.id}: no validator is recorded`);
    // The hub side changed alone: Solana's second key no longer names a hub validator for relay id 1.
    const hubMoved: ReviewedProgramRecord = {
      ...REVIEWED_PROGRAM_RECORD,
      programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.map((w) => (w.label === 'perChain[1] validators[1]' ? { ...w, value: `0x${'00'.repeat(12)}${'44'.repeat(20)}` } : w)) } : p)),
    };
    expect(recordNetworkProblems(hubMoved).some((p) => p.startsWith(`reviewed-programs ${CONN_CONFIG.id}: the validator key ${keys[1]!.slice(0, 12)}… is the address ${addressOf(keys[1]!)}, which isn't one of the hub's validators`))).toBe(true);
  });

  it('only the message layer’s own perChain[1] words below its recorded length, each at its real slot, count as hub validators', () => {
    const stranger = `0x04${'ab'.repeat(64)}`;
    const strangerAddress = `0x${bytesToHex(keccak_256(Buffer.from(stranger.slice(4), 'hex')).subarray(12))}`;
    const keys = CONN_CONFIG.fields.validators!.split(' ');
    const withStranger = (r: ReviewedProgramRecord) => ({ ...r, programs: r.programs.map((p) => (p.id === CONN_CONFIG.id ? { ...CONN_CONFIG, fields: { ...CONN_CONFIG.fields, validators: `${keys[0]} ${stranger}` } } : p)) });
    const strangerFails = (r: ReviewedProgramRecord) => recordNetworkProblems(withStranger(r)).some((p) => p.startsWith(`reviewed-programs ${CONN_CONFIG.id}: the validator key ${stranger.slice(0, 12)}… is the address ${strangerAddress}, which isn't one of the hub's validators`));
    const addWord = (id: string, word: { label: string; slot: string; value: string }): ReviewedProgramRecord => ({
      ...REVIEWED_PROGRAM_RECORD,
      programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === id ? { ...(p as EvmStorageRecord), words: [...(p as EvmStorageRecord).words, word] } : p)),
    });
    const entry = BigInt(`0x${bytesToHex(keccak_256(Buffer.from('00'.repeat(31) + '01' + '00'.repeat(31) + '05', 'hex')))}`);
    const data = BigInt(`0x${bytesToHex(keccak_256(Buffer.from(entry.toString(16).padStart(64, '0'), 'hex')))}`);
    const at = (i: number) => `0x${(data + BigInt(i)).toString(16).padStart(64, '0')}`;
    const value = `0x${'00'.repeat(12)}${strangerAddress.slice(2)}`;
    const validators = REVIEWED_PROGRAM_RECORD.programs.find((p): p is EvmStorageRecord => p.id === 'sodax-message-validators-sonic')!;
    // The real layout: the recorded words sit where the mapping puts them.
    expect(BigInt(validators.words.find((w) => w.label === 'perChain[1] validators length')!.slot)).toBe(entry);
    for (const i of [0, 1, 2]) expect(BigInt(validators.words.find((w) => w.label === `perChain[1] validators[${i}]`)!.slot)).toBe(data + BigInt(i));
    expect(strangerFails(REVIEWED_PROGRAM_RECORD)).toBe(true);
    // Index 9, past the recorded length of 3, at its own slot: not a hub validator.
    expect(strangerFails(addWord(validators.id, { label: 'perChain[1] validators[9]', slot: at(9), value }))).toBe(true);
    // The same label on the hub asset manager's settings: not the message layer's.
    expect(strangerFails(addWord('sodax-hub-asset-manager-settings', { label: 'perChain[1] validators[2]', slot: at(2), value }))).toBe(true);
    // A word inside the length but at another slot: not a hub validator either.
    const moved: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.map((w) => (w.label === 'perChain[1] validators[2]' ? { ...w, slot: at(7), value } : w)) } : p)) };
    expect(strangerFails(moved)).toBe(true);
    // The length word at another slot: no hub validator counts, so Solana's real keys fail too.
    const noLength: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.map((w) => (w.label === 'perChain[1] validators length' ? { ...w, slot: at(0) } : w)) } : p)) };
    expect(recordNetworkProblems(noLength).filter((p) => p.startsWith(`reviewed-programs ${CONN_CONFIG.id}: the validator key `) && p.endsWith('recorded on Sonic (none)'))).toHaveLength(2);
    // The stranger's address with a byte set above it, at index 2's real slot: not an address word, so it links nothing.
    for (const high of [`0x${'00'.repeat(11)}01${strangerAddress.slice(2)}`, `0x01${'00'.repeat(11)}${strangerAddress.slice(2)}`]) {
      const dirty: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.map((w) => (w.label === 'perChain[1] validators[2]' ? { ...w, value: high } : w)) } : p)) };
      expect(strangerFails(dirty), high).toBe(true);
    }
    // And the one way in: the stranger at index 2's real slot (as a re-review would record it) links.
    const replaced: ReviewedProgramRecord = { ...REVIEWED_PROGRAM_RECORD, programs: REVIEWED_PROGRAM_RECORD.programs.map((p) => (p.id === validators.id ? { ...validators, words: validators.words.map((w) => (w.label === 'perChain[1] validators[2]' ? { ...w, value } : w)) } : p)) };
    expect(strangerFails(replaced)).toBe(false);
  });
});

describe('the reader', () => {
  it('an option tag other than 0 or 1 is out of shape, never read as some', () => {
    const b = Uint8Array.from(Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[CONFIG.address]!.data!, 'base64'));
    const at = 8 + 32 + 16 + 4 + 20 + 32 + 32 + 32 + 1; // proposedOwner's tag
    expect(b[at]).toBe(1);
    b[at] = 2;
    expect(() => decodeSolanaAccount('sodax-asset-manager-config', b, 'x')).toThrow('x: an option out of shape');
    const ms = Uint8Array.from(Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[MS.multisig]!.data!, 'base64'));
    const rent = 8 + 32 + 32 + 2 + 4 + 8 + 8; // rentCollector's tag
    expect(ms[rent]).toBe(0);
    ms[rent] = 2;
    expect(() => decodeSquadsMultisig({ owner: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf', executable: false, data: ms }, 'm')).toThrow('m: an option out of shape');
  });

  it('a multisig owned by another program is refused, whatever its bytes', () => {
    const data = Uint8Array.from(Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[MS.multisig]!.data!, 'base64'));
    expect(() => decodeSquadsMultisig({ owner: OTHER_KEY, executable: false, data }, 'm')).toThrow(`m: not a Squads v4 multisig (owner ${OTHER_KEY})`);
  });

  it('decodes a token’s rate limit and the account-creation fee, leaving out what moves', () => {
    const limit = decodeSolanaAccount('sodax-rate-limit-config', Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[LIMIT_SOL.address]!.data!, 'base64'), 'l');
    expect(Object.keys(limit)).toEqual(['ratePerSecond', 'maxAvailable', 'isInitialized', 'tokenMint', 'bump', 'rest']);
    expect(limit.tokenMint).toBe(SOLANA_SYSTEM_PROGRAM);
    expect(decodeSolanaAccount('sodax-token-account-fee', Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[FEE.address]!.data!, 'base64'), 'f')).toEqual({ token: USDC_MINT, fee: '296000', rest: 'none' });
  });

  it('reads a program-data head both ways, and refuses one out of shape', () => {
    const head = programDataHead(AM.lastDeploySlot, AM.upgradeAuthority);
    const acc = { owner: 'BPFLoaderUpgradeab1e11111111111111111111111', executable: false, data: Uint8Array.from([...Buffer.from(head, 'hex'), ...standInCode('x', 100)]) };
    expect(programDataOf(acc, 'x')).toMatchObject({ lastDeploySlot: AM.lastDeploySlot, upgradeAuthority: AM.upgradeAuthority, size: 100, head });
    const noCode = { ...acc, data: acc.data.subarray(0, SOLANA_PROGRAM_DATA_HEAD_BYTES) };
    expect(() => programDataOf(noCode, 'x')).toThrow('no code');
    const badTag = Uint8Array.from(acc.data);
    badTag[12] = 2;
    expect(() => programDataOf({ ...acc, data: badTag }, 'x')).toThrow('upgrade authority out of shape');
    // Frozen: the None tag, the old authority's bytes left after it (as Squads v4's are), read as no authority.
    const frozen = Uint8Array.from(acc.data);
    frozen[12] = 0;
    expect(programDataOf({ ...acc, data: frozen }, 'x')).toMatchObject({ lastDeploySlot: AM.lastDeploySlot, upgradeAuthority: null, size: 100 });
  });

  it('decodes each layout from the recorded bytes, as the record holds them, and the multisig', () => {
    for (const p of sol) {
      if (p.kind !== 'solana-account') continue;
      expect(decodeSolanaAccount(p.layout, Buffer.from(SOLANA_FIXTURE.providers[SF]!.accounts[p.address]!.data!, 'base64'), p.address), p.id).toEqual(p.fields);
    }
    const ms = decodeSquadsMultisig({ owner: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf', executable: false, data: Buffer.from(SOLANA_FIXTURE.providers[PN]!.accounts[MS.multisig]!.data!, 'base64') }, MS.multisig);
    expect(ms).toMatchObject({ threshold: 2, timeLock: 0, configAuthority: null, transactionIndex: 42, members: MS.members });
  });
});

describe('solana-program-keep', () => {
  const keep = async (argv: string[], tweak?: (s: Record<string, SolanaStubState>) => void, exists = false) => {
    const replay = solanaReplay(NOW_S, tweak);
    const lines: string[] = [];
    const written: { path: string; bytes: Uint8Array }[] = [];
    const code = await solanaProgramKeepMain(argv, { fetch: replay.fetch, log: (l) => lines.push(l), pause: async () => undefined, record: R, exists: () => exists, write: (path, bytes) => written.push({ path, bytes }) });
    return { code, lines, written, seen: replay.seen };
  };

  it('downloads the code from both providers, prints its sha256, says it is the record’s, writes it; reads only', async () => {
    const r = await keep([AM.program, '--out', '/kept/am.so']);
    expect(r.code).toBe(0);
    expect(r.written).toHaveLength(1);
    expect(r.written[0]!.path).toBe('/kept/am.so');
    expect(bytesToHex(sha256(r.written[0]!.bytes))).toBe(AM.codeSha256);
    expect(r.lines.at(-1)).toBe(`sha256 ${AM.codeSha256}  /kept/am.so (${AM.size - SOLANA_PROGRAM_DATA_HEAD_BYTES} bytes written)`);
    expect(r.lines).toContain(`  the record's ${AM.id}: the same code (last deployed in slot ${AM.lastDeploySlot})`);
    expect(new Set(r.seen.map((s) => s.method))).toEqual(new Set(['getGenesisHash', 'getSlot', 'getBlockTime', 'getAccountInfo']));
  });

  it('a provider on another chain writes nothing (exit 1)', async () => {
    const r = await keep([AM.program, '--out', '/k'], (s) => (s[SF]!.genesisHash = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'));
    expect(r.code).toBe(1);
    expect(r.written).toEqual([]);
    expect(r.lines).toContain(`FAIL ${HOST(SF)} is on the chain of genesis EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG, not Solana`);
  });

  it('new code says so; providers that disagree, a provider down, or an existing file write nothing', async () => {
    const changed = await keep([AM.program, '--out', '/k'], data(AM.programData, (b) => (b[4] = b[4]! + 1)));
    expect(changed.code).toBe(0);
    expect(changed.lines.some((l) => l.includes('this is new code, not the reviewed copy'))).toBe(true);
    const split = await keep([AM.program, '--out', '/k'], data(AM.programData, (b) => (b[100] = b[100]! ^ 1), [SF]));
    expect(split.code).toBe(1);
    expect(split.written).toEqual([]);
    const down = await keep([AM.program, '--out', '/k'], (s) => (s[SF]!.down = true));
    expect(down.code).toBe(2);
    expect(down.written).toEqual([]);
    await expect(keep([AM.program, '--out', '/k'], undefined, true)).rejects.toThrow('never overwrites');
    await expect(keep(['not-an-address', '--out', '/k'])).rejects.toThrow('is not a Solana address');
  });
});
