# Linked accounts: signing in without waiting for the email check (design)

Status: **Built on `perf/linked-match-skip` (D1043, decided by the Tech Lead on 2026-12-11). This file is the
design it was built from and is history: the current state is `architecture.md` and `security.md` "Sign-in step 4"
and `operations.md`. One thing was built stricter than written here: only a browser that remembers a word for the
pinned root asks the providers anything more, and a word is remembered for links made by choice too (D1043 says
why). Section 11's decisions are answered in D1043.**

What follows is the text as it stood while parked (2026-12-10, D1016).

- **Why parked.** It helps only linked accounts on a browser that has signed in before. The gain is small and
  uneven: about 1.5 s on the first measured sign-in and 0.1 to 0.3 s on the second, and none when the NEAR providers
  answer after the 300 ms grace. It sits next to the roughly 6 s wait for NEAR, which quiet sign-in already hides.
- **Revisit only if** measurements on real linked users show that the wait for the email check is usually well
  above 0.6 s. Then this design still needs its security review and the decisions of section 11 before any code.

If it is ever built, this becomes a batch spec: once merged it is history, and the current-state docs describe what
was built.

**No change to how a path or a key is derived.** Nothing here changes a path, a derivation input, a token check, a
contract call or an API route. The wallet a sign-in opens is chosen exactly as today: by the contract, checked by the
vault on both NEAR providers and by the pairing check. The design only changes *when* the vault stops waiting for the
email issuer's `google-match`.

## 1. The problem, measured

Sign-in step 4 (D995) lets a returning Google user of an app with email login go on without waiting for
`google-match`; the match then runs in the background. It was decided for one kind of user only: a Google identity
that both NEAR providers say has **its own, opened wallet**, on a browser whose pin names no other root.

On sandbox-dev (build `dc30cb6a`, a returning Google user, two sign-ins) the diagnostic of D1010 showed the marks
`hana-match:asked`, `hana-match:why-pin-other-root`, `hana-match:waited` both times. The account is a **member of a
linked wallet** (its Google sign-in opens the wallet of an email identity). So it waited:

| | first | second |
|---|---|---|
| `verify` | 2,423 ms | 1,032 ms |
| of which `matchRtt` (the email issuer's answer) | 1,931 ms | 582 ms |
| `standing` (the decision to wait) | 1 to 2 ms | 1 to 2 ms |

Linked members are not a corner case: every user who joined a Google sign-in to an email wallet (or the reverse) is
one, and they are returning users by definition.

## 2. What the rules protect today

### 2.1 The device's pin (D263)

After a sign-in whose key passed the pairing check, the vault stores, in this browser, the root whose wallet the
identity opened (`writePin`). At the next sign-in `checkPin` compares:

- same root, no pin yet, or the identity itself: nothing more;
- **anything else** (the identity was unlinked, or is now in another account): the new path must be confirmed on
  **both** providers, each asked alone, or the sign-in is refused.

**The attack it stops:** one lying or compromised NEAR provider telling the vault that a known identity now belongs
to another root. Without the pin the user would be sent to a wallet chosen by the attacker (who is its root), and
would deposit there. The pin makes a *change* of wallet on a known device need two providers.

### 2.2 `judgeStanding` (D995, `packages/web/src/vault/standing.ts`)

It answers one question: *can `google-match` change anything for this sign-in?* If not, the sign-in need not wait.
Each rule and the outcome it guards against:

| Rule | A sign-in waits when | The wrong outcome it prevents |
|---|---|---|
| Plain Google answer | the answer carries a `caseB` proof or an `as` | that sign-in *asks* to add an email; it needs the match's link token |
| Both providers, same answer | one is unread, malformed, for another identity, or they differ | one stale or lying provider saying "has a wallet" for a Google account that has none: the sign-in would open a **new empty wallet** instead of being joined to its email wallet (case A), and that join is then impossible for good (D122) |
| `status: own`, `opened: true` | **not own** (member or pending), or not opened | *not opened*: case A may apply, only the match can make the join. *pending*: the sign-in must end in the waiting-link screens, which word themselves from the match. *member*: see 2.3 |
| Pin names no other root | **the pin names another root**, or can't be read | D263's question is open (the device last opened another wallet for this identity): the sign-in must take the slow, fully checked road. Also, with a pin for another root the chain may now say "own, not opened": case A again |

### 2.3 Why a member waits today: not for safety of the path

For an **active member**, reading the code end to end (`matchGoogle`, `apps/email-issuer/src/decide.ts`,
`memberLinkHow`):

1. **The match can attach no link.** The issuer's `judge` gives a member (`reaches` is true) only `linked`,
   `pending`, `both_wallets`, `unlinked`, `none` or `case_b`. `case_a` (the only join a plain Google sign-in can
   carry) needs a Google identity with *no* wallet. `case_b` needs the `caseB` proof, which rule 1 excludes.
2. **The match is not a gate.** When the issuer is down, slow or says the access token is another account's, a
   member signs in anyway (D255: "an identity that can't be case A logs in").
3. **The match does not choose the path.** `ownPath` reads `get_identity`, `confirmPath` confirms the root's path on
   both providers, the contract derives for the path its own state names, and the pairing check refuses a key for any
   other path.

What the awaited match *does* give a member's sign-in is three things:

- (a) the directory row, the email hint and the sealed address: the background match gives the same (D995);
- (b) **the wording of the member's notice** (D865): for a Google member of an email wallet whose link was made
  automatically (`Member.auto` true), the match's answer for *this* sign-in decides `silent` (`linked` and
  Google-hosted: no notice at all), `chosen`, or `automatic` (cannot tell). For a link made by choice (`auto` false),
  and for any other pair of providers, the notice is `chosen` **without reading the match**;
- (c) for a *pending* member, the waiting-link screens.

So (b) is the only thing a member's go-ahead would lose, and only for automatic links.

## 3. The proposed rule: when a member may go ahead

A second way to qualify, beside D995's. **Every part required; any failure means "wait for the match exactly as
today".**

1. **Plain Google answer.** D995's rule 1, unchanged.
2. **Both providers, each asked alone, say the same about the identity** (`get_identity`): this identity's key,
   `status: member`, a root `R` of a supported provider, a known `effective_at_ms` that is not in the future, the
   same `account_epoch`, and **no retirement** field set (section 5.6). Any difference between the two answers: wait.
3. **Both providers say the same about the account** (`get_account` of the identity): root `R`, this identity listed
   once as a member, `active: true`, the same `effective_at_ms` as in 2, the same `auto` flag, the same epoch, and
   this identity's key not in `unlinked`. (Today the first provider's `get_account` is read for the notice, and
   `get_identity` of the identity and of the root on both providers for D263's confirmation. The rule shares those
   answers and adds **one read**: `get_account` on the second provider.)
4. **The device's pin names exactly `R`.** Not "no pin" (a new browser waits, as today, and shows the notice), not
   unreadable, not another root.
5. **The notice would be the same without the match.** One of:
   - `auto` is false on both providers, or the pair is not Google-member-of-email-root: the notice is `chosen` today
     whatever the match says, so nothing changes; **or**
   - `auto` is true and this device **remembers that the last awaited match judged this very link `silent`**
     (section 4). Then the sign-in shows no notice, as it would today.
   - `auto` true and nothing remembered: **wait** (the match must say how to word it).
6. **In time:** all of it answered within D995's own limit (slot 1's read plus `STANDING_GRACE_MS`). The reads are
   one round trip each on warm connections.

Then the sign-in goes on as D995's does: the match runs in the background with `link: false`; `ownPath`,
`confirmPath` on both providers, `checkPin`, the member's notice (unless `silent`), the contract and the pairing
check all run **exactly as today**. The rule only removes the wait.

Not allowed to go ahead, by design: a pending member (rule 2), a member on a new browser (rule 4), an identity the
chain now says is on its own while the pin names a root (it fails rule 2: this is today's `pin_other_root` wait and
D263's question), a member whose root is retiring or retired (5.6).

## 4. The one new thing stored: how the link was last judged

Only for automatic links. After a sign-in that **waited** for the match, passed the pairing check, and whose notice
was judged `silent`, the vault stores beside the pin, in the same store:

`linkId` = the existing `sha256("hana-id/member-link/v1|rootKey|memberKey|effectiveAtMs")`, and the word `silent`.

- It names a link, not a person: a hash the notice already uses. No address, no email, no token.
- It is used only when the `linkId` recomputed from **both providers' answers of this sign-in** is the same. A link
  removed and made again has another `effective_at_ms`, so another id: nothing is remembered for it.
- It is deleted when a background match for that link answers anything but `linked` and Google-hosted (section 5.7)
  and whenever the pin is written with another root. It lives exactly as long as the pin does.
- A missing, unreadable or malformed entry means "nothing remembered": wait.

The notice for `chosen` and `automatic` links is not touched: it is still written and the sign-in window still
answers it (at once, when this device kept the link). Skipping that round trip is a separate question (decision 4).

## 5. Every case where going ahead could open the wrong wallet or leak an address

For each: what happens under the proposed rule, and whether the match being awaited would have changed it.

1. **The member was unlinked since the pin was written** (in this browser or another). Both providers say `own`:
   rule 2 fails, the sign-in waits, and D263 confirms the changed path as today. *One* provider still says member:
   they differ, wait. *Both* providers are behind the chain and still say member: the sign-in goes ahead toward
   `R`'s path, `confirmPath` passes (both stale), the contract opens the session on the identity's **own** path (its
   state is the truth), and the vault's pairing check refuses the key for `R`'s path; `movedPath` then takes the own
   path only after its own checks. This is today's behaviour too: the awaited match never stopped it. No wrong
   wallet. From layout v7 the contract also ends sessions on the wallet's path opened before the unlink or in its
   millisecond (PR 322), which no client rule can weaken.
2. **A link is waiting** (`pending`). Rule 2 fails. Waits; the waiting-link screens as today.
3. **The member moved to another root `R'`.** The pin names `R`: rule 4 fails. Waits; D263 confirms.
4. **Two browsers.** The other browser's actions reach this one only through the chain, which both providers are
   asked about at every sign-in. A stale pin can only make this browser *wait* (rule 4), never go ahead wrongly. The
   remembered `silent` is per browser; a browser without it waits.
5. **A stale or lying provider.** One: the two differ, wait. Both, about membership: case 1. Both, about `auto`
   (saying "by choice" for an automatic link): the notice shown is `chosen` instead of `silent`/`automatic`: a notice
   *is* shown, with wording that pushes removal a little more. No wallet or address consequence.
6. **Contract v6 and v7 (PR 322: retiring a root, session cutoffs).** v7 adds `retirement` to `get_identity` and
   `get_account`. While a root's retirement is waiting or in force, the oldest active member takes the root's
   power and sessions opened before it are refused. The rule: **any retirement information that is not empty, on
   either provider, means wait.** A contract that does not send the field (v5, v6) is read as "none". The parser
   must read the field for this rule, and `sameView` must compare it; an answer with a retirement in a shape the
   vault does not know is "malformed": wait. Session cutoffs are enforced by the contract when the new session is
   opened; going ahead opens a new session by the same call as today.
7. **The Google account's address changed, so today's match would no longer say `linked`.** With a remembered
   `silent`, this sign-in shows no notice where today it would show the `automatic` one. The background match's
   answer then deletes the memory, the vault sets `hana-match:disagreed`, and the next sign-in waits and shows the
   notice. **This is the one user-visible difference of the design: one sign-in without a notice that today would
   have had one.** The wallet opened is the same either way. Decision 2.
8. **An address shown to the wrong person.** The wallet's addresses reach the partner page only after the contract
   opened the session for a valid Google token of this member and the key passed the pairing check: unchanged. The
   match was never a condition for that (2.3 point 2). The sealed email address arrives late and is attached by
   D995's own rule (same identity, same session, the hold of `ADDRESS_HOLD_MS`).
9. **The background match fails or is slow.** As D995: nothing changes for the sign-in; the directory row and hint
   are written at the next one.
10. **The issuer's own view of the chain disagrees** (it says `case_a`: "this Google account has no wallet"). The
    issuer already logs `late_match_disagrees`; the answer is dropped, as for D995.

## 6. What is derived or shown before the check answers

With the match in the background, before it answers, the sign-in may already have: asked both providers (identity,
account, the root's view), shown the member's notice (unless `silent`), sent `POST /v1/login`, received and checked
the key, derived the addresses of `R`'s wallet and told the page. All of that is what happens today *after* the
match, and none of it uses the match's answer except the notice's wording (rule 5 makes that the same). The
instant sign-in's early lines (D982) have their own rules and are not changed.

Nothing is derived from the pin or the remembered word: they only decide whether to wait.

## 7. The expected saving, honestly

- On the two measured sign-ins the wait was 1,931 and 582 ms. Going ahead still needs both providers' answers
  (about one round trip, 330 to 500 ms from Malaysia by `appRtt`), which today run beside the match. So the saving is
  about **`matchRtt` minus that round trip: roughly 1.5 s on the first, 0.1 to 0.3 s on the second**: 1 to 10 % of
  a 14 to 16 s sign-in whose largest part (NEAR and the MPC, about 6 s) is untouched.
- **It will not help when:** the providers answer later than slot 1's read plus 300 ms (`why-slow`: then nobody
  goes ahead, linked or not); the link is automatic and this browser has not yet seen a waited sign-in for it; the
  browser is new (no pin); the link is pending; a root is retiring; the app has no email login (no match at all).
- For `chosen` links the notice's own round trip through the sign-in window remains (decision 4).
- It should be **measured on sandbox-dev before and after** with the existing marks; if the issuer's answer is
  usually near 600 ms, the gain is small and the Tech Lead may prefer not to build it (decision 1).

## 8. Changes needed

- **Contract: none. API: none. Email issuer: none.** (`late_match_disagrees` already exists.)
- **Vault only** (`packages/web`): `standing.ts` gains the member rule (pure, as today's); `login.ts` hands it the
  account answers it already reads, stores and reads the remembered word, and deletes it on a disagreeing late
  answer; `parseIdentityView` / `parseAccountView` (`packages/core`) read v7's retirement field when present.
- New `hana-match:why-*` names for the member rule's own reasons (D1010's style: names only).
- Staff's switch (`lateMatch: false`) turns this off with the rest of step 4. Decision 3 asks whether it needs its
  own switch.
- Docs with the code: `architecture.md`, `security.md` ("Sign-in step 4"), `operations.md` (the marks' table).

## 9. Tests needed

Unit (`standing.ts`, pure): every rule alone and each provider alone failing it; the two answers differing in each
field; `auto` differing; the identity listed twice, not listed, inactive, in `unlinked`; `effective_at_ms` in the
future; each retirement shape (absent, null, set, unknown); pin none / unreadable / another root / the identity
itself.

Vault (`match-not-awaited.test.ts` style, orders pinned by held requests, never by time):

- a member with a chosen link goes ahead: `/v1/login` sent with the match unanswered, `link: false`, the notice
  written exactly as when the match is awaited; every read counted (one `get_account` on the second provider more
  than today, nothing else);
- an automatic link: waits without the memory; goes ahead with it and shows no notice; the memory is written only
  after a waited, successful, `silent` sign-in and only for that `linkId`;
- each case of section 5, with the wallet opened and the screens shown compared against the same case with staff's
  switch off (they must be identical, except case 7's one notice);
- case 1 with both providers stale: the pairing check refuses, and the sign-in ends as today;
- a late answer that is not `linked` and hosted deletes the memory; the next sign-in waits;
- cancel, sign-out and a newer sign-in during the background match (D995's own tests, for a member);
- staff's switch off: exactly as before, no mark.

End to end (Chromium, the e2e stack): a member of an email wallet, chosen and automatic; an unlink in a second
browser context between two sign-ins; a v7 chain with a retiring root. A by-hand mutation pass over the rule.

## 10. Risks

1. **One sign-in without the notice** after the Google address changed (5.7). Small, bounded to one sign-in, same
   wallet.
2. **A rule with more parts is easier to get wrong** than D995's. Mitigation: the rule is pure and judged twice
   (each provider alone, then together), the path's own checks are untouched, and the security review reads the
   rule against section 5.
3. **v7 is not merged.** If its `retirement` shape changes after this is built, an unknown shape means "wait"
   (fails safe), but the tests must be updated with it.
4. **Small gain if the issuer is usually fast.** Measure first.
5. **Browser storage.** The remembered word lives with the pin (the vault frame's own store, partitioned by the
   partner's site in current browsers): it does not carry across apps, so each app's first sign-in waits.

## 11. Open decisions for the Tech Lead

1. **Build it at all?** Recommended: **yes, but measure first.** Read `matchRtt` on ten sandbox-dev sign-ins of a
   linked account. If it is usually above 1 s, build; if usually near 0.6 s, park it: the gain is about 0.2 s.
2. **Accept one sign-in without the notice when the Google address has changed (5.7)?** Recommended: **yes.** The
   same wallet opens, the next sign-in shows the notice, and staff see `hana-match:disagreed`. The alternative is
   to leave automatic links waiting and build only the "by choice" half (no user-visible difference at all).
3. **Its own staff switch, or D995's?** Recommended: **D995's one switch.** One thing to turn off in an incident.
4. **Later: also skip the notice's round trip when this browser already kept the link?** Recommended: **not now.**
   It changes who remembers "kept" (the sign-in window today), and needs its own design.
5. **Require a pin for the root (new browsers wait)?** Recommended: **yes.** A new browser is where the notice
   matters most, and where D263 has nothing to compare.
6. **Who reviews?** Recommended: a security review of the built rule against section 5 before merge, and a second
   person confirming the review (the four-eyes rule), since a wrong "go ahead" here touches which wallet opens.

## 12. If it is ever built: the decision text to file then

Not a decision today (D1016 parks the design). If the Tech Lead takes it up again, this is the text to file as a
new decision, after the answers to section 11:

> **Dxxxx. A linked member's sign-in may go on without waiting for the email match.**
> Date · Status: proposed (design `docs/linked-match-skip-spec.md`), not built.
> A Google sign-in of an app with email login goes ahead, with `google-match` in the background (`link: false`),
> also when both NEAR providers, each asked alone, agree that the identity is an **active member** of root `R`
> (`get_identity` and `get_account`: same root, epoch, activation time and `auto` flag; not pending, not unlinked,
> no retirement), this browser's pin names `R`, and the member's notice would be worded the same without the match
> (a link made by choice; or an automatic link this browser last saw judged `silent` for the same link id). In
> every other case it waits as before. The path, its confirmation on both providers, the pin check, the notice, the
> contract call and the pairing check are unchanged. Why it is safe: for a member the match can attach no link, is
> not a gate (D255) and does not choose the path; it only words the notice. Accepted: after a change of the Google
> account's address, one sign-in shows no notice where it would have; the late answer then makes the next one wait.
> No contract, API or issuer change. Staff's `lateMatch` switch turns it off. Address impact: none.
