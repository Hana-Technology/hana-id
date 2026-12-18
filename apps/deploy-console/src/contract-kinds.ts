// Build and Check's run kinds (./contract-run.ts), apart from the steps' code: ./deploy.ts (and ./data.ts through it)
// load the contract-upgrade library only when a step runs, so the console starts as fast as before.
export const CONTRACT_KINDS = ['contract-prepare', 'contract-verify'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];
export const isContractKind = (k: unknown): k is ContractKind => (CONTRACT_KINDS as readonly unknown[]).includes(k);
/** Each kind's command (its run record's). */
export const CONTRACT_KIND_COMMAND = { 'contract-prepare': 'contract:prepare', 'contract-verify': 'contract:verify' } as const;
