// A link change relayed on a passkey proof: the relay with its open-relay slot settled on every path, and a refusal
// of a proof this API verified settled as `POST /v1/login` settles it (passkey/limits.ts: the verifier mismatch, the
// address refusal, the alarm). Shared by the removal routes (retire.ts) and the link routes (links.ts), whose proofs
// are the passkey's ordinary proofs with a `link_change`, `link_account` or removal nonce; the sign-in's own relay
// (login.ts) keeps its own, which also counts first-time passkeys.
//
// SECURITY: nothing here logs the proof, its key or its `sub`; the lines carry the app, the request and the public
// transaction hash.
import type { VerifiedPasskeyProof } from '@hana-id/core/passkey';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import type { ContractCall } from '../near/tx.ts';
import type { RelayResult } from '../relayer-key.ts';
import { relay } from '../relayer-pool.ts';
import { type AddressVerdict, forgetPasskeyConfig, passkeyAddressVerdict } from './chain.ts';
import { PASSKEY_VERIFIER_PANICS_WITH_ADDRESS, type RelaySlot, isPasskeyStateRefusal, isPasskeyVerifierMismatch, recordPasskeyAddressRefusal, recordPasskeyMismatch, settledPasskeyRelay } from './limits.ts';

export interface PasskeyRelay {
  /** The slot taken for this relay (`reservePasskeyRelay`). */
  slot: Extract<RelaySlot, { ok: true }>;
  /** The proof as this API verified it. */
  proof: Pick<VerifiedPasskeyProof, 'rpId' | 'origin'>;
  /** `verifyPasskeyLogin`'s `pairInForce` for this proof. */
  pairWasInForce: boolean;
  /** The app the request came through, counted and stopped on a mismatch; null for Passport Home (an alarm line only). */
  app: { id: string; org_id: string | null; scope_id: string } | null;
}

/**
 * Relays `call` from the session pool within the slot's deadline and settles the slot and any refusal. A refusal of
 * the contract's passkey check is a mismatch; one about the proof's web address or passkey domain only when the pair
 * is still in force on both providers (login.ts, the same rule); anything else is no verdict on the proof.
 */
export async function relayOnPasskey(env: Env, request: Request, exec: ExecutionContext | undefined, at: { requestId: string; endpoint: string }, call: ContractCall, p: PasskeyRelay): Promise<RelayResult> {
  const { slot, proof, pairWasInForce, app } = p;
  const relayed = relay(env, 'session', call, at.requestId, undefined, { notAfterMs: slot.notAfterMs });
  let addressVerdict: AddressVerdict | null = null;
  const settled = await settledPasskeyRelay(
    slot,
    exec,
    relayed,
    async (res) => {
      if (res.ok) return false;
      if (isPasskeyStateRefusal(env, res)) {
        addressVerdict = await passkeyAddressVerdict(env, { rpId: proof.rpId, origin: proof.origin }, res.failedBlock, pairWasInForce).catch((): AddressVerdict => 'address_list_unreadable');
        return addressVerdict === 'in_force';
      }
      return isPasskeyVerifierMismatch(env, res);
    },
    async (res, wasMismatch) => {
      if (res.ok) return;
      if (!app) {
        // Home has no app to count against or stop: the address keeps its slot (settle), and this line is the alarm.
        if (wasMismatch) {
          forgetPasskeyConfig();
          log({ event: 'passkey_verifier_mismatch', requestId: at.requestId, endpoint: at.endpoint, nearTx: res.nearTx }, 'error');
        }
        return;
      }
      if (addressVerdict) {
        if (addressVerdict === 'in_force') await recordPasskeyMismatch(env, request, app, res.nearTx, res.error, Date.now(), at.requestId, PASSKEY_VERIFIER_PANICS_WITH_ADDRESS);
        else await recordPasskeyAddressRefusal(env, app, res.nearTx, addressVerdict, Date.now(), at.requestId);
        return;
      }
      if (!wasMismatch) return;
      forgetPasskeyConfig();
      await recordPasskeyMismatch(env, request, app, res.nearTx, res.error, Date.now(), at.requestId);
    },
  );
  return settled.result;
}
