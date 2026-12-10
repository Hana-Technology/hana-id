//! Removing a passkey from its wallet (`docs/passkey-spec.md` "Removing a passkey: the design of its own piece", D1005,
//! D1013; layout v7).
//!
//! A wallet whose root is a passkey can have that passkey **removed**: after a wait the passkey stops being a way in,
//! and the wallet's other active sign-ins (its backups, members of the root's account) go on opening the same path.
//!
//! - **ADDRESS IMPACT: none.** The path is `{scope_id}#{provider}#{sub}#{key_index}` of the root for good, removed or
//!   not: nothing here reads, writes or changes a path, and the MPC is asked for exactly the path it was asked for
//!   before. A removal changes who may open a session on that path, never the path.
//! - **What a removal does not do.** It does not take the wallet's key back: whoever opened the wallet was sent the
//!   key of its path, and that key never changes. A removal stops new sessions and new derivations by the passkey,
//!   and sessions opened before it took force. Nothing more.
//! - **The bytes.** No new preimage form: `links::link_change_preimage` with the action `retire-root` or
//!   `cancel-retire-root`, the root's identity key, and in the field the link actions call `member` **the actor's
//!   identity key**. The actor's proof is a token, or an ORDINARY passkey proof (`passkeys.rs`
//!   `verify_account_proof`: a registering proof is refused), whose `aud` reaches the scope through `session_scope`
//!   as every link method's does, never through the exit list.
//! - **In force is a function of time**, the same for every reader (`removal_at`): recorded (`in_force_at_ms != 0`),
//!   or `now >= max(effective_at_ms, changes_unlock_floor_ms)` with an active backup in the account. Taking force
//!   bumps no epoch. A call that succeeds and finds it in force but not recorded records the moment it took force
//!   (`note_removal`; never that call's own time); no refusal depends on that write, so a refused call that undoes
//!   it changes no answer. The call that records it also marks every member that is active at that moment active
//!   for good (`settle_backups`), and so does a member's leaving under a removal in force: a recorded removal always
//!   has a backup that no later unlock floor sends back to waiting (D1013, decided 2026-12-10). A removal not yet recorded can go back to waiting when an unpause raises the floor (as
//!   a waiting member does); a recorded one never does.
//! - **The epoch** moves on a request, a cancel and a voiding. Each proof names the epoch, so each works once.
//! - **Voiding.** A waiting removal is deleted in the same call that leaves the account without an active backup
//!   (`unlink_identity`, `cancel_link`). Should one come due with no active backup all the same, it is not in force,
//!   reads as absent, and the next successful call deletes it.
//! - **Once in force**: the removed passkey is refused wherever a session would be opened and as the actor of every
//!   link method; its record is never deleted; the root's power (unlinking other members) passes to the oldest
//!   active member; the last active sign-in can't be unlinked; the root's kind no longer fills its slot in the
//!   account (`assert_room`); sessions on the wallet's path opened before the removal took force are refused.
//! - **An unlinked member's sessions** (the same hole, closed with the same refusal): `unlink_identity` writes the
//!   block time under the root's key (`wallet_sessions_from`), and a session on that path opened before it, or in
//!   that same millisecond, is refused.

use near_sdk::serde_json::json;
use near_sdk::{env, near};

use crate::links::{hex, ik, link_change_preimage, nonce_of, IdentityKey};
use crate::sessions::StoredSession;
use crate::governance::schedule;
use crate::{delay_at, events, webauthn, HanaSigner, HanaSignerExt};

/// The `link_change` action that asks for a removal.
pub const RETIRE_ACTION: &str = "retire-root";
/// The `link_change` action that cancels a waiting removal.
pub const CANCEL_RETIRE_ACTION: &str = "cancel-retire-root";
/// The removal wait of a new deployment and of a state migrated from v6: 7 days (D966).
pub const DEFAULT_RETIRE_DELAY_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const MAX_RETIRE_DELAY_MS: u64 = 30 * 24 * 60 * 60 * 1000;

// The three refusals this layout adds to calls that existed before it. Each text is the whole panic message (no
// place in the source before it, as the passkey verifier's are), written once, as a literal the API's generated
// list of the contract's refusals reads (`apps/api/scripts/signer-panics.ts`).
pub(crate) fn refuse_removed() -> ! {
    env::panic_str("This sign-in was removed from its wallet")
}
pub(crate) fn refuse_last_sign_in() -> ! {
    env::panic_str("A wallet must keep one sign-in")
}
pub(crate) fn refuse_cut_session() -> ! {
    env::panic_str("This session was opened before a sign-in was removed, sign in again")
}

/// A removal asked for a root, stored under the root's identity key (`HanaSigner::retired`). Fixed size, so recording
/// that it took force adds no storage.
#[near(serializers = [borsh])]
#[derive(Clone, Debug, PartialEq)]
pub struct Retirement {
    /// Who asked: the root itself or an active member.
    pub requested_by: IdentityKey,
    pub requested_at_ms: u64,
    /// When it may take force (it also waits for `changes_unlock_floor_ms`).
    pub effective_at_ms: u64,
    /// 0 until a successful call records the moment it took force; then that moment, for good.
    pub in_force_at_ms: u64,
}

/// A removal as `get_account` and `get_identity` show it. The same answer whether or not a call has recorded it.
#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq)]
pub struct RetirementView {
    /// The identity key of who asked, hex.
    pub requested_by: String,
    pub requested_at_ms: u64,
    /// When it takes force, the unlock floor counted (while it waits); when it took force (once in force).
    pub effective_at_ms: u64,
    /// In force at this block's time.
    pub in_force: bool,
    /// The moment it took force; `null` while it waits.
    pub in_force_at_ms: Option<u64>,
    /// Whether that moment is stored. Only then is the removal final: one in force but not recorded can go back to
    /// waiting if the contract is paused and unpaused before any call records it.
    pub recorded: bool,
}

/// Where a root's removal stands at a given time.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Removal {
    /// None asked for (or one that came due with no active backup: it reads as absent and is deleted by the next
    /// successful call).
    None,
    Waiting(Retirement),
    /// In force since `since`, recorded or not.
    InForce { retirement: Retirement, since: u64 },
}

#[near]
impl HanaSigner {
    /// Asks for the removal of the passkey that is the root of the actor's account in `scope_id`. `jwt` is the
    /// actor's proof: a token of an active member, or an ordinary passkey proof of the root itself; its nonce is
    /// `link_change` with the action `retire-root`, the root's identity key and the actor's. Refused unless the root
    /// is a passkey, the actor is the root or an active member, `epoch` is the account's, no removal is waiting or in
    /// force, and the account has an active backup. It takes force `retire_delay_ms` later (never before
    /// `changes_unlock_floor_ms`). Returns that time. Payable as `link_identity`: the caller pays the storage it adds.
    #[payable]
    pub fn retire_root(&mut self, scope_id: String, jwt: String, epoch: u64, salt: Vec<u8>) -> u64 {
        self.assert_not_paused();
        let storage_before = env::storage_usage();
        let (scope_id, root, j, now) = self.removal_actor(scope_id, &jwt, RETIRE_ACTION, epoch, &salt);
        match self.removal_at(&root, now) {
            Removal::Waiting(_) => env::panic_str("A removal is already waiting"),
            Removal::InForce { .. } => refuse_removed(),
            Removal::None => {}
        }
        if !self.has_active_backup(&root, now) {
            refuse_last_sign_in();
        }
        let effective_at_ms = now.saturating_add(self.retire_delay_at(now));
        self.retired.insert(root, Retirement { requested_by: j, requested_at_ms: now, effective_at_ms, in_force_at_ms: 0 });
        self.bump_epoch(&root);
        events::emit("root_retiring", json!({ "scope_id": scope_id, "root": hex(&root), "by": hex(&j), "effective_at_ms": effective_at_ms }));
        self.flush_removals();
        self.charge_storage(storage_before, 0);
        effective_at_ms
    }

    /// Cancels the waiting removal of the root of the actor's account. `jwt` as for `retire_root`, with the action
    /// `cancel-retire-root`. By the root or any active member. Immediate. One in force can't be cancelled.
    #[payable]
    pub fn cancel_retire_root(&mut self, scope_id: String, jwt: String, epoch: u64, salt: Vec<u8>) {
        self.assert_not_paused();
        let storage_before = env::storage_usage();
        let (scope_id, root, j, now) = self.removal_actor(scope_id, &jwt, CANCEL_RETIRE_ACTION, epoch, &salt);
        match self.removal_at(&root, now) {
            Removal::None => env::panic_str("No removal is waiting"),
            Removal::InForce { .. } => refuse_removed(),
            Removal::Waiting(_) => {}
        }
        self.retired.remove(&root);
        self.bump_epoch(&root);
        events::emit("root_retire_cancelled", json!({ "scope_id": scope_id, "root": hex(&root), "by": hex(&j) }));
        self.flush_removals();
        self.charge_storage(storage_before, 0);
    }

    /// Owner: the wait of removals asked from now on (a waiting removal keeps the time it was given). Between the
    /// link wait (`change_delay_ms` in force) and 30 days. An increase applies now; a decrease only after
    /// `governance_delay_ms`, as a decrease of the key delay does. Event `delay_changed` (`which`: `retire`).
    pub fn set_retire_delay_ms(&mut self, retire_delay_ms: u64) {
        self.assert_owner();
        let now = env::block_timestamp_ms();
        // The link wait in force is its highest value from here on: a scheduled change of it is only ever a decrease.
        assert!(retire_delay_ms >= self.change_delay_at(now) && retire_delay_ms <= MAX_RETIRE_DELAY_MS, "Retire delay must be between the link wait and 30 days");
        let wait = self.governance_delay_at(now);
        self.retire_delay_ms = self.retire_delay_at(now);
        let effective_at_ms = schedule(&mut self.retire_delay_ms, &mut self.pending_retire_delay, retire_delay_ms, now, wait);
        events::emit("delay_changed", json!({ "which": "retire", "value_ms": retire_delay_ms, "effective_at_ms": effective_at_ms }));
    }
}

impl HanaSigner {
    /// The removal wait in force at `now` (a scheduled decrease counts once its time has come).
    pub(crate) fn retire_delay_at(&self, now: u64) -> u64 {
        delay_at(self.retire_delay_ms, &self.pending_retire_delay, now)
    }

    /// The lowest the removal wait is or is scheduled to be: what the link wait may never exceed.
    pub(crate) fn lowest_retire_delay(&self, now: u64) -> u64 {
        let current = self.retire_delay_at(now);
        self.pending_retire_delay.as_ref().map_or(current, |p| current.min(p.change_delay_ms))
    }

    /// Whether `root`'s account has a member that is active at `now` (a backup that can open the wallet).
    pub(crate) fn has_active_backup(&self, root: &IdentityKey, now: u64) -> bool {
        self.accounts.get(root).is_some_and(|a| a.members.iter().any(|m| self.member_active(m, now)))
    }

    /// Where `root`'s removal stands at `now`. Pure: the one rule every reader uses.
    pub(crate) fn removal_at(&self, root: &IdentityKey, now: u64) -> Removal {
        let Some(retirement) = self.retired.get(root).cloned() else { return Removal::None };
        if retirement.in_force_at_ms != 0 {
            let since = retirement.in_force_at_ms;
            return Removal::InForce { retirement, since };
        }
        let due = retirement.effective_at_ms.max(self.changes_unlock_floor_ms);
        if now < due {
            Removal::Waiting(retirement)
        } else if self.has_active_backup(root, now) {
            Removal::InForce { retirement, since: due }
        } else {
            Removal::None
        }
    }

    pub(crate) fn removal_in_force(&self, root: &IdentityKey, now: u64) -> bool {
        matches!(self.removal_at(root, now), Removal::InForce { .. })
    }

    /// Panics if `key` is a root whose removal is in force.
    pub(crate) fn assert_not_removed(&self, key: &IdentityKey, now: u64) {
        if self.removal_in_force(key, now) {
            refuse_removed();
        }
    }

    /// Brings the stored removal of `root` in line with `removal_at`, in a call that touches the account: one in
    /// force but not recorded gets the moment it took force (`root_retired`); one that came due with no active
    /// backup is deleted (`root_retire_cancelled`, `by` null). No epoch bump, and nothing any reader can observe
    /// changes: `removal_at` answers the same before and after, so it does not matter whether the call succeeds.
    pub(crate) fn note_removal(&mut self, scope_id: &str, root: &IdentityKey, now: u64) {
        let Some(stored) = self.retired.get(root).cloned() else { return };
        if stored.in_force_at_ms != 0 {
            return;
        }
        match self.removal_at(root, now) {
            Removal::Waiting(_) => {}
            Removal::InForce { since, .. } => {
                self.retired.insert(*root, Retirement { in_force_at_ms: since, ..stored });
                events::emit("root_retired", json!({ "scope_id": scope_id, "root": hex(root), "in_force_at_ms": since }));
                self.settle_backups(scope_id, root, now);
            }
            Removal::None => {
                self.retired.remove(root);
                events::emit("root_retire_cancelled", json!({ "scope_id": scope_id, "root": hex(root), "by": null }));
            }
        }
    }

    /// Marks every member of `root`'s account that is active at `now` (past its own wait and the unlock floor) active
    /// for good, as its own next sign-in would (`settle`; event `identity_link_activated`). Called when a removal's
    /// taking force is recorded and when a member leaves under a removal in force: from then the passkey opens
    /// nothing, so a later unpause must not send the wallet's only sign-ins back to waiting (D1013, decided
    /// 2026-12-10). A member still waiting at `now` is not marked and waits as before. The mark gives its holder
    /// nothing a sign-in of its own would not: only a member that could already sign in gets it.
    pub(crate) fn settle_backups(&mut self, scope_id: &str, root: &IdentityKey, now: u64) {
        let Some(mut account) = self.accounts.get(root).cloned() else { return };
        let floor = self.changes_unlock_floor_ms;
        let mut marked = Vec::new();
        for member in account.members.iter_mut().filter(|m| !m.active && now >= m.effective_at_ms && now >= floor) {
            member.active = true;
            marked.push((member.key, member.provider.clone()));
        }
        if marked.is_empty() {
            return;
        }
        self.accounts.insert(*root, account);
        for (key, provider) in marked {
            events::emit("identity_link_activated", json!({ "scope_id": scope_id, "root": hex(root), "member": hex(&key), "provider": provider }));
        }
    }

    /// After a member left `root`'s account (`by` did it): a waiting removal is void if no active backup is left
    /// (deleted, `root_retire_cancelled`); under a removal in force the account must still have one (`A wallet must
    /// keep one sign-in`). The member's removal has already bumped the epoch.
    pub(crate) fn after_member_left(&mut self, scope_id: &str, root: &IdentityKey, by: &IdentityKey, now: u64) {
        let Some(stored) = self.retired.get(root).cloned() else { return };
        if self.has_active_backup(root, now) {
            if self.removal_in_force(root, now) {
                self.settle_backups(scope_id, root, now);
            }
            return;
        }
        // Recorded, or due: the passkey is gone or going at this very moment, so the member that just left was the
        // wallet's last way in.
        if stored.in_force_at_ms != 0 || now >= stored.effective_at_ms.max(self.changes_unlock_floor_ms) {
            refuse_last_sign_in();
        }
        self.retired.remove(root);
        events::emit("root_retire_cancelled", json!({ "scope_id": scope_id, "root": hex(root), "by": hex(by) }));
    }

    /// Who holds the root's power over `root`'s account at `now`: the root, or, once its removal is in force, the
    /// oldest active member (the lowest `effective_at_ms`; the lower identity key breaks a tie). Computed, never
    /// stored.
    pub(crate) fn acting_root(&self, root: &IdentityKey, now: u64) -> IdentityKey {
        if !self.removal_in_force(root, now) {
            return *root;
        }
        self.accounts
            .get(root)
            .and_then(|a| a.members.iter().filter(|m| self.member_active(m, now)).min_by_key(|m| (m.effective_at_ms, m.key)).map(|m| m.key))
            .unwrap_or(*root)
    }

    /// The removal of `root` as the views show it.
    pub(crate) fn retirement_view(&self, root: &IdentityKey, now: u64) -> Option<RetirementView> {
        let (retirement, since) = match self.removal_at(root, now) {
            Removal::None => return None,
            Removal::Waiting(retirement) => (retirement, None),
            Removal::InForce { retirement, since } => (retirement, Some(since)),
        };
        Some(RetirementView {
            requested_by: hex(&retirement.requested_by),
            requested_at_ms: retirement.requested_at_ms,
            effective_at_ms: since.unwrap_or(retirement.effective_at_ms.max(self.changes_unlock_floor_ms)),
            in_force: since.is_some(),
            in_force_at_ms: since,
            recorded: retirement.in_force_at_ms != 0,
        })
    }

    /// Whether `session` may no longer be used because a sign-in of its wallet was removed after it was opened:
    /// the root's removal is in force and the session was opened before the moment it took force, or a member was
    /// unlinked at or after the time it was opened. The two differ at the boundary (decided by the Tech Lead,
    /// 2026-12-10, D1013): a session opened in the very millisecond the removal took force is kept (the passkey
    /// could open none then, so it is a backup's); one opened in the very millisecond of an unlink is refused (the
    /// unlinked member can have opened it in the same block, before the unlink ran). Reads `retired` only for a passkey's path, `wallet_sessions_from`
    /// for every path; writes nothing. The root's key comes from the stored path's first three parts, which can
    /// hold no `#` (a scope id is contract-made or `global`, `valid_provider`, `valid_sub`); a path of any other
    /// shape is refused, never skipped.
    pub(crate) fn session_cut_off(&self, session: &StoredSession, now: u64) -> bool {
        let parts: Vec<&str> = session.path.split('#').collect();
        let [scope_id, provider, sub, _key_index] = parts.as_slice() else { env::panic_str("Corrupt session path") };
        let root = ik(scope_id, provider, sub);
        let opened = session.opened_no_earlier_than();
        if *provider == webauthn::PROVIDER {
            if let Removal::InForce { since, .. } = self.removal_at(&root, now) {
                if opened < since {
                    return true;
                }
            }
        }
        self.wallet_sessions_from.get(&root).is_some_and(|unlinked_at| opened <= *unlinked_at)
    }

    /// The checks `retire_root` and `cancel_retire_root` share, in the design's order: the salt, the proof, the
    /// scope, the actor's key, the root, the nonce for `action`, then that the root is a passkey, that the actor is
    /// the root or an active member, and the epoch. Returns the scope, the root, the actor and the block time; the
    /// stored removal has been brought up to date (`note_removal`).
    fn removal_actor(&mut self, scope_id: String, jwt: &str, action: &str, epoch: u64, salt: &[u8]) -> (String, IdentityKey, IdentityKey, u64) {
        crate::links::assert_salt(salt);
        let token = self.verify_account_proof(jwt);
        let scope_id = self.session_scope(&token.provider, &token.aud, &scope_id);
        let j = ik(&scope_id, &token.provider, &token.sub);
        let root = self.root_of(&j);
        let signer = env::current_account_id();
        let expected = nonce_of(&link_change_preimage(signer.as_str(), &scope_id, action, &root, &j, epoch, salt));
        assert!(token.nonce.as_deref() == Some(expected.as_str()), "Link nonce doesn't match");
        let now = env::block_timestamp_ms();
        let root_provider = self.accounts.get(&root).map_or(token.provider.as_str(), |a| a.root_provider.as_str());
        assert!(root_provider == webauthn::PROVIDER, "Only a passkey can be removed from its wallet");
        self.assert_active_in(&scope_id, &j, &root, now);
        assert!(epoch == self.epoch_of(&root), "Wrong epoch");
        self.note_removal(&scope_id, &root, now);
        (scope_id, root, j, now)
    }

    /// The account of `root` exists wherever this is called (a removal needs a member, and so an account).
    fn bump_epoch(&mut self, root: &IdentityKey) {
        let mut account = self.accounts.get(root).cloned().unwrap_or_else(|| refuse_last_sign_in());
        account.epoch += 1;
        self.accounts.insert(*root, account);
    }

    pub(crate) fn flush_removals(&mut self) {
        self.retired.flush();
        self.wallet_sessions_from.flush();
        self.accounts.flush();
    }
}
