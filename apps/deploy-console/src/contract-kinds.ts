// Build and Check's run kinds (./contract-run.ts), apart from the steps' code: ./deploy.ts (and ./data.ts through it)
// load the contract-upgrade library only when a step runs, so the console starts as fast as before.
export const CONTRACT_KINDS = ['contract-prepare', 'contract-verify'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];
export const isContractKind = (k: unknown): k is ContractKind => (CONTRACT_KINDS as readonly unknown[]).includes(k);
/** Each kind's command (its run record's). */
export const CONTRACT_KIND_COMMAND = { 'contract-prepare': 'contract:prepare', 'contract-verify': 'contract:verify' } as const;

// Propose, Approve and Execute's run kinds (./contract-run.ts runSigningStep): the steps that sign, on in a console
// started with `--sign` only.
export const SIGN_KINDS = ['contract-propose', 'contract-approve', 'contract-execute'] as const;
export type SignKind = (typeof SIGN_KINDS)[number];
export const isSignKind = (k: unknown): k is SignKind => (SIGN_KINDS as readonly unknown[]).includes(k);
/** Each signing kind's command (its run record's). */
export const SIGN_KIND_COMMAND = { 'contract-propose': 'contract:propose', 'contract-approve': 'contract:approve', 'contract-execute': 'contract:execute' } as const;
/** Each signing kind's step in the contract-upgrade library. */
export const SIGN_KIND_STEP = { 'contract-propose': 'propose', 'contract-approve': 'approve', 'contract-execute': 'execute' } as const;
