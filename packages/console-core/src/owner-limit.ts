// How many owners an organisation may have, and what everyone who hits the limit reads (the partner portal, the staff
// console, the RPC answers). A subpath of its own, importing nothing, so the portal's page can take it without the rest
// of console-core.
//
// Every owner is emailed when something important changes, and one run of the admin Worker's email job makes at most
// RUN_BUDGET calls (apps/admin/src/mail.ts): a notice to more people than fit in one never goes out. This limit, the most
// security contacts an organisation may have (SECURITY_CONTACTS_MAX) and that budget go together: raise none alone
// (apps/admin/test/owner-limit.test.ts fails).

/** At most this many owners in an organisation: those it has, plus those on their way (open owner invites, waiting grants). */
export const MAX_OWNERS = 20;

export const OWNER_LIMIT_TEXT = `An organisation can have up to ${MAX_OWNERS} owners. Remove one first, or add this person as a viewer.`;
