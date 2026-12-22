// Email sharing's two secrets (docs/identity-token-spec.md), throwaway: made when the stack starts, one set per run,
// never written anywhere. IDENTITY_SEAL_KEY is one key on both sides: the email issuer seals the address a person
// proved and the API opens it.
const key = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
export const IDENTITY_SEAL_KEY = `1:${key()}`;
export const EMAIL_CONSENT_KEY = key();
