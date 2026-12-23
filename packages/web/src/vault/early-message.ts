// A message handed over while the wallet loads (hana_signEarly), as the vault keeps it: its own copy, made when it
// arrives, and the request it becomes once there is a wallet. What is shown before that and what is signed after it are
// read from the same copy; the page has no way to change it. core's decodeEarlyMessage says which messages are taken.
import { APPROVAL_KIND, approvalContent, type EarlyMessageKind, type EarlySignMethod, type EarlySignParams, type PortRequest } from '@hana-id/core';
import { decodeEarlyMessage } from '@hana-id/core/decode';

export type EarlySignRequest = Extract<PortRequest, { method: EarlySignMethod }>;

export interface EarlyMessage {
  readonly kind: EarlyMessageKind;
  /** Exactly what is signed (or hashed into what is signed), as the approval request carries it. */
  readonly bytes: Uint8Array;
  /** The request to sign it, once the wallet is there: for the session's own account where the page named none. */
  request(id: string, addresses: { readonly evm: string; readonly stellar: string }): EarlySignRequest;
}

/** The message to hold, or null: it isn't one that can be shown before there is an account. */
export function earlyMessage(early: EarlySignParams): EarlyMessage | null {
  const p = structuredClone(early);
  const request = (id: string, a: { readonly evm: string; readonly stellar: string }): EarlySignRequest => {
    switch (p.method) {
      case 'personal_sign':
        return { v: 1, id, method: p.method, params: [p.params[0], a.evm] };
      case 'stellar_signMessage':
        // An account the page named is checked against the wallet's as ever.
        return { v: 1, id, method: p.method, params: { address: a.stellar, ...p.params } };
      case 'near_signMessage':
        return { v: 1, id, method: p.method, params: p.params };
    }
  };
  // The bytes come from the method's params alone; the account plays no part in them.
  const { bytes } = approvalContent(request('', { evm: '', stellar: '' }));
  const kind = APPROVAL_KIND[p.method] as EarlyMessageKind;
  return decodeEarlyMessage(kind, bytes) === null ? null : { kind, bytes, request };
}
