//! State migrations, run by the contract account only (`#[private]`).
//!
//! - `migrate`: what `execute_upgrade` calls on the new code, in the deploy receipt. This version's: v6 → v7
//!   (removing a passkey, `docs/passkey-spec.md` "Removing a passkey: the design of its own piece", D1005, D1013) in
//!   place: it reads the exact v6 root struct below, keeps every field and appends the v7 fields: two empty maps
//!   under their own new storage keys (`StorageKey::Retired`, `WalletSessionsFrom`), the removal wait at 7 days and
//!   no scheduled change of it. So every scope, client, session, issuer key, account, link, `opened` mark, wallet
//!   fingerprint, passkey record and address, pending change, governance setting and exit client survives and no
//!   address changes. No existing storage entry is read or rewritten: only the root struct grows.
//!   On a v5 state (sandbox-dev at the time of writing: its v6 upgrade had not been run) it runs the v5 → v6 step
//!   first (passkeys, D998: the two passkey address lists empty and three maps under `StorageKey::Passkeys`,
//!   `RsaPasskeyCounts`, `RsaPasskeyList`), then v6 → v7: the result is byte for byte the state a v6 upgrade
//!   followed by a v7 upgrade leaves (tested). On a v4 or v3 state the older steps run before those.
//!   It **refuses** (`The provider name passkey is taken`, which reverts the deploy) a state in which the name
//!   `passkey` is already in use: an issuer of that name (self-issued or not), or a console audience or shared
//!   client (in force or waiting) whose provider is `passkey`, and, on a state written by v5 code or older, an exit
//!   client of that name too (v6's and v7's own `set_exit_clients` let `("passkey", "hana-home")` in). From v6 on
//!   that name means "the contract verified a passkey", so nothing that a token could reach may carry it.
//!   On a v7 state (a later v7 → v7 fix) it keeps the state as it is, after the same check: running it twice
//!   changes nothing.
//!
//! There is no v2 or earlier migration any more. A v2 state doesn't parse as any later layout (it is shorter), so
//! `migrate` refuses it.
//!
//! `migrate` panics `Unexpected state version` on a state it doesn't migrate from, so a stray run can't corrupt state.
//! Rollback: a panicking `migrate` reverts the deploy with it (one receipt), so the old code and its state stay. Once
//! v7 is in, v6 code can't come back by upgrade: its `migrate` reads the v6 (or older) layout, which a v7 state
//! doesn't parse as (trailing fields), so it panics and the deploy is reverted. A v7 fix is the way forward.

use near_sdk::borsh::BorshDeserialize;
use near_sdk::serde_json::json;
use near_sdk::store::{LookupMap, LookupSet};
use near_sdk::{env, near, AccountId, PublicKey};

use crate::governance::{PendingOwner, PendingUpgrade, PendingWithdrawal, Watchdog, STATE_VERSION};
use crate::issuers::PendingKeyChange;
use crate::{events, exit, fingerprints, link_counter, links, passkeys, registry, self_issued, sessions, webauthn, DelayChange, HanaSigner, HanaSignerExt, Issuer, PendingSharedClient, Scope, StorageKey};

const STATE_KEY: &[u8] = b"STATE";

/// The v3 root struct (`develop` 81ebfa06, email login and the link counter), field for field. Only `migrate` and its
/// tests read it.
#[near(serializers = [borsh])]
pub(crate) struct HanaSignerV3 {
    pub owner: AccountId,
    pub mpc: AccountId,
    pub ckd_domain_id: u64,
    pub console_audiences: Vec<(String, String)>,
    pub sponsors: Vec<AccountId>,
    pub shared_clients: Vec<(String, String)>,
    pub pending_shared_clients: Vec<PendingSharedClient>,
    pub change_delay_ms: u64,
    pub pending_change_delay: Option<DelayChange>,
    pub public_registration: bool,
    pub issuers: LookupMap<String, Issuer>,
    pub iss_index: LookupMap<String, String>,
    pub scopes: LookupMap<String, Scope>,
    pub client_index: LookupMap<(String, String), String>,
    pub removed_clients: LookupMap<(String, String), registry::RemovedClient>,
    pub pending_adds: LookupMap<(String, String), u32>,
    pub next_scope: u64,
    pub sessions: LookupMap<Vec<u8>, sessions::StoredSession>,
    pub session_queue: LookupMap<u64, sessions::QueueEntry>,
    pub queue_head: u64,
    pub queue_tail: u64,
    pub state_version: u32,
    pub issuer_key_delay_ms: u64,
    pub pending_issuer_key_delay: Option<DelayChange>,
    pub governance_delay_ms: u64,
    pub pending_governance_delay: Option<DelayChange>,
    pub watchdogs: Vec<Watchdog>,
    pub keys_slow_until_ms: u64,
    pub key_changes: Vec<PendingKeyChange>,
    pub next_key_change: u64,
    pub updater_keys: Vec<PublicKey>,
    pub paused: bool,
    pub pending_upgrade: Option<PendingUpgrade>,
    pub pending_owner: Option<PendingOwner>,
    pub pending_withdrawal: Option<PendingWithdrawal>,
    pub pending_console_audiences: Vec<PendingSharedClient>,
    pub unpaused_at_ms: u64,
    pub changes_unlock_floor_ms: u64,
    pub sessions_valid_from_ms: u64,
    pub pending_updater_keys: Vec<PublicKey>,
    pub self_issued: Vec<self_issued::SelfIssued>,
    pub links: LookupMap<links::IdentityKey, links::MemberRecord>,
    pub accounts: LookupMap<links::IdentityKey, links::Account>,
    pub opened: LookupSet<links::IdentityKey>,
    pub unrecorded_wallets: bool,
    pub link_counter: link_counter::LinkCounter,
}

/// The v4 root struct (`develop` 11f0c820, the exit client; what sandbox-dev runs since 2026-12-08), field for field: the
/// v3 fields, then the v4 ones. Only `migrate` and its tests read it.
#[near(serializers = [borsh])]
pub(crate) struct HanaSignerV4 {
    pub owner: AccountId,
    pub mpc: AccountId,
    pub ckd_domain_id: u64,
    pub console_audiences: Vec<(String, String)>,
    pub sponsors: Vec<AccountId>,
    pub shared_clients: Vec<(String, String)>,
    pub pending_shared_clients: Vec<PendingSharedClient>,
    pub change_delay_ms: u64,
    pub pending_change_delay: Option<DelayChange>,
    pub public_registration: bool,
    pub issuers: LookupMap<String, Issuer>,
    pub iss_index: LookupMap<String, String>,
    pub scopes: LookupMap<String, Scope>,
    pub client_index: LookupMap<(String, String), String>,
    pub removed_clients: LookupMap<(String, String), registry::RemovedClient>,
    pub pending_adds: LookupMap<(String, String), u32>,
    pub next_scope: u64,
    pub sessions: LookupMap<Vec<u8>, sessions::StoredSession>,
    pub session_queue: LookupMap<u64, sessions::QueueEntry>,
    pub queue_head: u64,
    pub queue_tail: u64,
    pub state_version: u32,
    pub issuer_key_delay_ms: u64,
    pub pending_issuer_key_delay: Option<DelayChange>,
    pub governance_delay_ms: u64,
    pub pending_governance_delay: Option<DelayChange>,
    pub watchdogs: Vec<Watchdog>,
    pub keys_slow_until_ms: u64,
    pub key_changes: Vec<PendingKeyChange>,
    pub next_key_change: u64,
    pub updater_keys: Vec<PublicKey>,
    pub paused: bool,
    pub pending_upgrade: Option<PendingUpgrade>,
    pub pending_owner: Option<PendingOwner>,
    pub pending_withdrawal: Option<PendingWithdrawal>,
    pub pending_console_audiences: Vec<PendingSharedClient>,
    pub unpaused_at_ms: u64,
    pub changes_unlock_floor_ms: u64,
    pub sessions_valid_from_ms: u64,
    pub pending_updater_keys: Vec<PublicKey>,
    pub self_issued: Vec<self_issued::SelfIssued>,
    pub links: LookupMap<links::IdentityKey, links::MemberRecord>,
    pub accounts: LookupMap<links::IdentityKey, links::Account>,
    pub opened: LookupSet<links::IdentityKey>,
    pub unrecorded_wallets: bool,
    pub link_counter: link_counter::LinkCounter,
    pub exit_clients: Vec<(String, String)>,
    pub pending_exit_clients: Vec<PendingSharedClient>,
    pub exit_window: exit::ExitWindow,
}

/// The v5 root struct (`next` d1959b00, wallet fingerprints; what sandbox-dev runs since 2026-12-09), field for field:
/// the v4 fields, then the v5 map. Only `migrate` and its tests read it.
#[near(serializers = [borsh])]
pub(crate) struct HanaSignerV5 {
    pub owner: AccountId,
    pub mpc: AccountId,
    pub ckd_domain_id: u64,
    pub console_audiences: Vec<(String, String)>,
    pub sponsors: Vec<AccountId>,
    pub shared_clients: Vec<(String, String)>,
    pub pending_shared_clients: Vec<PendingSharedClient>,
    pub change_delay_ms: u64,
    pub pending_change_delay: Option<DelayChange>,
    pub public_registration: bool,
    pub issuers: LookupMap<String, Issuer>,
    pub iss_index: LookupMap<String, String>,
    pub scopes: LookupMap<String, Scope>,
    pub client_index: LookupMap<(String, String), String>,
    pub removed_clients: LookupMap<(String, String), registry::RemovedClient>,
    pub pending_adds: LookupMap<(String, String), u32>,
    pub next_scope: u64,
    pub sessions: LookupMap<Vec<u8>, sessions::StoredSession>,
    pub session_queue: LookupMap<u64, sessions::QueueEntry>,
    pub queue_head: u64,
    pub queue_tail: u64,
    pub state_version: u32,
    pub issuer_key_delay_ms: u64,
    pub pending_issuer_key_delay: Option<DelayChange>,
    pub governance_delay_ms: u64,
    pub pending_governance_delay: Option<DelayChange>,
    pub watchdogs: Vec<Watchdog>,
    pub keys_slow_until_ms: u64,
    pub key_changes: Vec<PendingKeyChange>,
    pub next_key_change: u64,
    pub updater_keys: Vec<PublicKey>,
    pub paused: bool,
    pub pending_upgrade: Option<PendingUpgrade>,
    pub pending_owner: Option<PendingOwner>,
    pub pending_withdrawal: Option<PendingWithdrawal>,
    pub pending_console_audiences: Vec<PendingSharedClient>,
    pub unpaused_at_ms: u64,
    pub changes_unlock_floor_ms: u64,
    pub sessions_valid_from_ms: u64,
    pub pending_updater_keys: Vec<PublicKey>,
    pub self_issued: Vec<self_issued::SelfIssued>,
    pub links: LookupMap<links::IdentityKey, links::MemberRecord>,
    pub accounts: LookupMap<links::IdentityKey, links::Account>,
    pub opened: LookupSet<links::IdentityKey>,
    pub unrecorded_wallets: bool,
    pub link_counter: link_counter::LinkCounter,
    pub exit_clients: Vec<(String, String)>,
    pub pending_exit_clients: Vec<PendingSharedClient>,
    pub exit_window: exit::ExitWindow,
    pub wallet_fingerprints: LookupMap<fingerprints::FingerprintKey, Vec<(String, [u8; 32])>>,
}

/// The v6 root struct (`next` 8d990a88, passkeys), field for field: the v5 fields, then the v6 ones. Only `migrate` and
/// its tests read it.
#[near(serializers = [borsh])]
pub(crate) struct HanaSignerV6 {
    pub owner: AccountId,
    pub mpc: AccountId,
    pub ckd_domain_id: u64,
    pub console_audiences: Vec<(String, String)>,
    pub sponsors: Vec<AccountId>,
    pub shared_clients: Vec<(String, String)>,
    pub pending_shared_clients: Vec<PendingSharedClient>,
    pub change_delay_ms: u64,
    pub pending_change_delay: Option<DelayChange>,
    pub public_registration: bool,
    pub issuers: LookupMap<String, Issuer>,
    pub iss_index: LookupMap<String, String>,
    pub scopes: LookupMap<String, Scope>,
    pub client_index: LookupMap<(String, String), String>,
    pub removed_clients: LookupMap<(String, String), registry::RemovedClient>,
    pub pending_adds: LookupMap<(String, String), u32>,
    pub next_scope: u64,
    pub sessions: LookupMap<Vec<u8>, sessions::StoredSession>,
    pub session_queue: LookupMap<u64, sessions::QueueEntry>,
    pub queue_head: u64,
    pub queue_tail: u64,
    pub state_version: u32,
    pub issuer_key_delay_ms: u64,
    pub pending_issuer_key_delay: Option<DelayChange>,
    pub governance_delay_ms: u64,
    pub pending_governance_delay: Option<DelayChange>,
    pub watchdogs: Vec<Watchdog>,
    pub keys_slow_until_ms: u64,
    pub key_changes: Vec<PendingKeyChange>,
    pub next_key_change: u64,
    pub updater_keys: Vec<PublicKey>,
    pub paused: bool,
    pub pending_upgrade: Option<PendingUpgrade>,
    pub pending_owner: Option<PendingOwner>,
    pub pending_withdrawal: Option<PendingWithdrawal>,
    pub pending_console_audiences: Vec<PendingSharedClient>,
    pub unpaused_at_ms: u64,
    pub changes_unlock_floor_ms: u64,
    pub sessions_valid_from_ms: u64,
    pub pending_updater_keys: Vec<PublicKey>,
    pub self_issued: Vec<self_issued::SelfIssued>,
    pub links: LookupMap<links::IdentityKey, links::MemberRecord>,
    pub accounts: LookupMap<links::IdentityKey, links::Account>,
    pub opened: LookupSet<links::IdentityKey>,
    pub unrecorded_wallets: bool,
    pub link_counter: link_counter::LinkCounter,
    pub exit_clients: Vec<(String, String)>,
    pub pending_exit_clients: Vec<PendingSharedClient>,
    pub exit_window: exit::ExitWindow,
    pub wallet_fingerprints: LookupMap<fingerprints::FingerprintKey, Vec<(String, [u8; 32])>>,
    pub passkey_origins: Vec<(String, String)>,
    pub pending_passkey_origins: Vec<passkeys::PendingPasskeyOrigin>,
    pub passkeys: LookupMap<([u8; 32], [u8; 32]), passkeys::PasskeyRecord>,
    pub rsa_passkey_counts: LookupMap<[u8; 32], u32>,
    pub rsa_passkey_list: LookupMap<([u8; 32], u32), [u8; 32]>,
}

fn read_raw_state() -> Vec<u8> {
    env::storage_read(STATE_KEY).unwrap_or_else(|| env::panic_str("Unexpected state version"))
}

fn emit_migrated(from_version: u32) {
    events::emit("state_migrated", json!({ "from_version": from_version, "to_version": STATE_VERSION }));
}

#[near]
impl HanaSigner {
    /// Called by `execute_upgrade` on the new code. v6 → v7 (appends the removal fields), v5 → v7, v4 → v7 and
    /// v3 → v7 (the older steps first), or v7 → v7 (keeps the state). Anything else panics `Unexpected state version`,
    /// and a state that already uses the provider name `passkey` panics `The provider name passkey is taken`; either
    /// reverts the deploy. Each layout is tried whole (`try_from_slice` refuses trailing bytes), newest first.
    #[private]
    #[init(ignore_state)]
    pub fn migrate() -> Self {
        let raw = read_raw_state();
        let (this, from_version) = if let Ok(this) = Self::try_from_slice(&raw) {
            assert!(this.state_version == STATE_VERSION, "Unexpected state version");
            (this, STATE_VERSION)
        } else if let Ok(v6) = HanaSignerV6::try_from_slice(&raw) {
            assert!(v6.state_version == 6, "Unexpected state version");
            (Self::from_v6(v6), 6)
        } else if let Ok(v5) = HanaSignerV5::try_from_slice(&raw) {
            assert!(v5.state_version == 5, "Unexpected state version");
            (Self::from_v6(Self::from_v5(v5)), 5)
        } else if let Ok(v4) = HanaSignerV4::try_from_slice(&raw) {
            assert!(v4.state_version == 4, "Unexpected state version");
            (Self::from_v6(Self::from_v5(Self::from_v4(v4))), 4)
        } else {
            let v3 = HanaSignerV3::try_from_slice(&raw).unwrap_or_else(|_| env::panic_str("Unexpected state version"));
            assert!(v3.state_version == 3, "Unexpected state version");
            (Self::from_v6(Self::from_v5(Self::from_v4(Self::from_v3(v3)))), 3)
        };
        // A state written by v5 code or older knew no passkeys, so nothing in it may carry the name, the exit list
        // included; v6 and v7 states may hold `("passkey", "hana-home")` there (their own `set_exit_clients` lets it in).
        this.assert_passkey_name_free(from_version < 6);
        emit_migrated(from_version);
        this
    }
}

impl HanaSigner {
    /// Every v3 field as it is, then the v4 fields empty (the v4 layout; `from_v4` then adds v5's).
    pub(crate) fn from_v3(v3: HanaSignerV3) -> HanaSignerV4 {
        HanaSignerV4 {
            owner: v3.owner,
            mpc: v3.mpc,
            ckd_domain_id: v3.ckd_domain_id,
            console_audiences: v3.console_audiences,
            sponsors: v3.sponsors,
            shared_clients: v3.shared_clients,
            pending_shared_clients: v3.pending_shared_clients,
            change_delay_ms: v3.change_delay_ms,
            pending_change_delay: v3.pending_change_delay,
            public_registration: v3.public_registration,
            issuers: v3.issuers,
            iss_index: v3.iss_index,
            scopes: v3.scopes,
            client_index: v3.client_index,
            removed_clients: v3.removed_clients,
            pending_adds: v3.pending_adds,
            next_scope: v3.next_scope,
            sessions: v3.sessions,
            session_queue: v3.session_queue,
            queue_head: v3.queue_head,
            queue_tail: v3.queue_tail,
            state_version: 4,
            issuer_key_delay_ms: v3.issuer_key_delay_ms,
            pending_issuer_key_delay: v3.pending_issuer_key_delay,
            governance_delay_ms: v3.governance_delay_ms,
            pending_governance_delay: v3.pending_governance_delay,
            watchdogs: v3.watchdogs,
            keys_slow_until_ms: v3.keys_slow_until_ms,
            key_changes: v3.key_changes,
            next_key_change: v3.next_key_change,
            updater_keys: v3.updater_keys,
            paused: v3.paused,
            pending_upgrade: v3.pending_upgrade,
            pending_owner: v3.pending_owner,
            pending_withdrawal: v3.pending_withdrawal,
            pending_console_audiences: v3.pending_console_audiences,
            unpaused_at_ms: v3.unpaused_at_ms,
            changes_unlock_floor_ms: v3.changes_unlock_floor_ms,
            sessions_valid_from_ms: v3.sessions_valid_from_ms,
            pending_updater_keys: v3.pending_updater_keys,
            self_issued: v3.self_issued,
            links: v3.links,
            accounts: v3.accounts,
            opened: v3.opened,
            unrecorded_wallets: v3.unrecorded_wallets,
            link_counter: v3.link_counter,
            exit_clients: vec![],
            pending_exit_clients: vec![],
            exit_window: exit::ExitWindow::default(),
        }
    }

    /// Every v4 field as it is (sessions, scopes, issuers, accounts, links, `opened`, governance, the exit client), then
    /// the v5 map empty under its new storage key (the v5 layout; `from_v5` then adds v6's). No existing entry of any
    /// map is read or rewritten.
    pub(crate) fn from_v4(v4: HanaSignerV4) -> HanaSignerV5 {
        HanaSignerV5 {
            owner: v4.owner,
            mpc: v4.mpc,
            ckd_domain_id: v4.ckd_domain_id,
            console_audiences: v4.console_audiences,
            sponsors: v4.sponsors,
            shared_clients: v4.shared_clients,
            pending_shared_clients: v4.pending_shared_clients,
            change_delay_ms: v4.change_delay_ms,
            pending_change_delay: v4.pending_change_delay,
            public_registration: v4.public_registration,
            issuers: v4.issuers,
            iss_index: v4.iss_index,
            scopes: v4.scopes,
            client_index: v4.client_index,
            removed_clients: v4.removed_clients,
            pending_adds: v4.pending_adds,
            next_scope: v4.next_scope,
            sessions: v4.sessions,
            session_queue: v4.session_queue,
            queue_head: v4.queue_head,
            queue_tail: v4.queue_tail,
            state_version: 5,
            issuer_key_delay_ms: v4.issuer_key_delay_ms,
            pending_issuer_key_delay: v4.pending_issuer_key_delay,
            governance_delay_ms: v4.governance_delay_ms,
            pending_governance_delay: v4.pending_governance_delay,
            watchdogs: v4.watchdogs,
            keys_slow_until_ms: v4.keys_slow_until_ms,
            key_changes: v4.key_changes,
            next_key_change: v4.next_key_change,
            updater_keys: v4.updater_keys,
            paused: v4.paused,
            pending_upgrade: v4.pending_upgrade,
            pending_owner: v4.pending_owner,
            pending_withdrawal: v4.pending_withdrawal,
            pending_console_audiences: v4.pending_console_audiences,
            unpaused_at_ms: v4.unpaused_at_ms,
            changes_unlock_floor_ms: v4.changes_unlock_floor_ms,
            sessions_valid_from_ms: v4.sessions_valid_from_ms,
            pending_updater_keys: v4.pending_updater_keys,
            self_issued: v4.self_issued,
            links: v4.links,
            accounts: v4.accounts,
            opened: v4.opened,
            unrecorded_wallets: v4.unrecorded_wallets,
            link_counter: v4.link_counter,
            exit_clients: v4.exit_clients,
            pending_exit_clients: v4.pending_exit_clients,
            exit_window: v4.exit_window,
            wallet_fingerprints: LookupMap::new(StorageKey::WalletFingerprints),
        }
    }

    /// Every v5 field as it is (everything `from_v4` lists, and the wallet fingerprints), then the v6 fields empty: no
    /// passkey address in force or waiting, and the three passkey maps under their new storage keys. No existing
    /// entry of any map is read or rewritten. With no passkey address in force no passkey proof can verify, so the
    /// upgrade alone lets nobody in: the owner's `set_passkey_origins` and its governance delay do.
    pub(crate) fn from_v5(v5: HanaSignerV5) -> HanaSignerV6 {
        HanaSignerV6 {
            owner: v5.owner,
            mpc: v5.mpc,
            ckd_domain_id: v5.ckd_domain_id,
            console_audiences: v5.console_audiences,
            sponsors: v5.sponsors,
            shared_clients: v5.shared_clients,
            pending_shared_clients: v5.pending_shared_clients,
            change_delay_ms: v5.change_delay_ms,
            pending_change_delay: v5.pending_change_delay,
            public_registration: v5.public_registration,
            issuers: v5.issuers,
            iss_index: v5.iss_index,
            scopes: v5.scopes,
            client_index: v5.client_index,
            removed_clients: v5.removed_clients,
            pending_adds: v5.pending_adds,
            next_scope: v5.next_scope,
            sessions: v5.sessions,
            session_queue: v5.session_queue,
            queue_head: v5.queue_head,
            queue_tail: v5.queue_tail,
            state_version: 6,
            issuer_key_delay_ms: v5.issuer_key_delay_ms,
            pending_issuer_key_delay: v5.pending_issuer_key_delay,
            governance_delay_ms: v5.governance_delay_ms,
            pending_governance_delay: v5.pending_governance_delay,
            watchdogs: v5.watchdogs,
            keys_slow_until_ms: v5.keys_slow_until_ms,
            key_changes: v5.key_changes,
            next_key_change: v5.next_key_change,
            updater_keys: v5.updater_keys,
            paused: v5.paused,
            pending_upgrade: v5.pending_upgrade,
            pending_owner: v5.pending_owner,
            pending_withdrawal: v5.pending_withdrawal,
            pending_console_audiences: v5.pending_console_audiences,
            unpaused_at_ms: v5.unpaused_at_ms,
            changes_unlock_floor_ms: v5.changes_unlock_floor_ms,
            sessions_valid_from_ms: v5.sessions_valid_from_ms,
            pending_updater_keys: v5.pending_updater_keys,
            self_issued: v5.self_issued,
            links: v5.links,
            accounts: v5.accounts,
            opened: v5.opened,
            unrecorded_wallets: v5.unrecorded_wallets,
            link_counter: v5.link_counter,
            exit_clients: v5.exit_clients,
            pending_exit_clients: v5.pending_exit_clients,
            exit_window: v5.exit_window,
            wallet_fingerprints: v5.wallet_fingerprints,
            passkey_origins: vec![],
            pending_passkey_origins: vec![],
            passkeys: LookupMap::new(StorageKey::Passkeys),
            rsa_passkey_counts: LookupMap::new(StorageKey::RsaPasskeyCounts),
            rsa_passkey_list: LookupMap::new(StorageKey::RsaPasskeyList),
        }
    }

    /// Every v6 field as it is (everything `from_v5` lists, and the passkey lists and records), then the v7 fields: the
    /// two maps empty under their new storage keys, and the removal wait at its default of 7 days with no change
    /// scheduled (7 days is `MAX_CHANGE_DELAY_MS`, so it is never below the link wait). No existing entry of any map
    /// is read or rewritten: no account, link, session, record or path changes, so no address does.
    pub(crate) fn from_v6(v6: HanaSignerV6) -> Self {
        Self {
            owner: v6.owner,
            mpc: v6.mpc,
            ckd_domain_id: v6.ckd_domain_id,
            console_audiences: v6.console_audiences,
            sponsors: v6.sponsors,
            shared_clients: v6.shared_clients,
            pending_shared_clients: v6.pending_shared_clients,
            change_delay_ms: v6.change_delay_ms,
            pending_change_delay: v6.pending_change_delay,
            public_registration: v6.public_registration,
            issuers: v6.issuers,
            iss_index: v6.iss_index,
            scopes: v6.scopes,
            client_index: v6.client_index,
            removed_clients: v6.removed_clients,
            pending_adds: v6.pending_adds,
            next_scope: v6.next_scope,
            sessions: v6.sessions,
            session_queue: v6.session_queue,
            queue_head: v6.queue_head,
            queue_tail: v6.queue_tail,
            state_version: STATE_VERSION,
            issuer_key_delay_ms: v6.issuer_key_delay_ms,
            pending_issuer_key_delay: v6.pending_issuer_key_delay,
            governance_delay_ms: v6.governance_delay_ms,
            pending_governance_delay: v6.pending_governance_delay,
            watchdogs: v6.watchdogs,
            keys_slow_until_ms: v6.keys_slow_until_ms,
            key_changes: v6.key_changes,
            next_key_change: v6.next_key_change,
            updater_keys: v6.updater_keys,
            paused: v6.paused,
            pending_upgrade: v6.pending_upgrade,
            pending_owner: v6.pending_owner,
            pending_withdrawal: v6.pending_withdrawal,
            pending_console_audiences: v6.pending_console_audiences,
            unpaused_at_ms: v6.unpaused_at_ms,
            changes_unlock_floor_ms: v6.changes_unlock_floor_ms,
            sessions_valid_from_ms: v6.sessions_valid_from_ms,
            pending_updater_keys: v6.pending_updater_keys,
            self_issued: v6.self_issued,
            links: v6.links,
            accounts: v6.accounts,
            opened: v6.opened,
            unrecorded_wallets: v6.unrecorded_wallets,
            link_counter: v6.link_counter,
            exit_clients: v6.exit_clients,
            pending_exit_clients: v6.pending_exit_clients,
            exit_window: v6.exit_window,
            wallet_fingerprints: v6.wallet_fingerprints,
            passkey_origins: v6.passkey_origins,
            pending_passkey_origins: v6.pending_passkey_origins,
            passkeys: v6.passkeys,
            rsa_passkey_counts: v6.rsa_passkey_counts,
            rsa_passkey_list: v6.rsa_passkey_list,
            retired: LookupMap::new(StorageKey::Retired),
            wallet_sessions_from: LookupMap::new(StorageKey::WalletSessionsFrom),
            retire_delay_ms: crate::retire::DEFAULT_RETIRE_DELAY_MS,
            pending_retire_delay: None,
        }
    }

    /// Panics unless nothing a token could reach carries the provider name `passkey` (see the module's header). The
    /// lists are in the root struct, and the issuer is one storage read. `from_older`: the state was written by v5
    /// code or older, which knew no passkeys, so an exit client of that name is refused too; on a v6 state the exit
    /// list may hold `("passkey", "hana-home")`, which v6's own `set_exit_clients` let in.
    fn assert_passkey_name_free(&self, from_older: bool) {
        let named = |provider: &String| provider == webauthn::PROVIDER;
        let taken = self.issuers.contains_key(webauthn::PROVIDER)
            || self.self_issued.iter().any(|issuer| named(&issuer.provider))
            || self.console_audiences.iter().chain(&self.shared_clients).any(|client| named(&client.0))
            || self.pending_console_audiences.iter().chain(&self.pending_shared_clients).any(|pending| named(&pending.provider))
            || (from_older && (self.exit_clients.iter().any(|client| named(&client.0)) || self.pending_exit_clients.iter().any(|pending| named(&pending.provider))));
        assert!(!taken, "The provider name passkey is taken");
    }
}
