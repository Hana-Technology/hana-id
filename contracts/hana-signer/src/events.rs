//! NEP-297 events: `EVENT_JSON:{"standard":"hana-id","version":"1.5.0","event":...,"data":[{...}]}`. Version 1.1.0
//! (governance batch, D86) is additive over 1.0.0: new events, and `issuer_key_set` / `issuer_key_removed` gain fields
//! and are emitted when a key enters or leaves the active set. Version 1.2.0 (email login) is additive over 1.1.0:
//! `issuer_self_issued`, `signer_policy_set`, the `identity_link_*` / `identity_linked` / `identity_unlinked` events,
//! and `issuer_key_proposed` gains `signer` for a self-issued issuer's key. Version 1.3.0 (the exit client) is additive
//! over 1.2.0: `exit_clients_set`, `exit_session_opened`. Version 1.4.0 (wallet fingerprints, D982) is additive over
//! 1.3.0: `wallet_fingerprint_recorded`, `wallet_fingerprint_refused`. Version 1.5.0 (passkeys, layout v6) is additive
//! over 1.4.0: `passkey_origins_set`, `passkey_recorded`. Version 1.6.0 (removing a passkey, layout v7) is additive
//! over 1.5.0: `root_retiring`, `root_retire_cancelled`, `root_retired`, and `delay_changed` with `which`: `retire`.

use near_sdk::env;
use near_sdk::serde_json::{json, Value};

pub const STANDARD: &str = "hana-id";
pub const VERSION: &str = "1.6.0";

pub fn emit(event: &str, data: Value) {
    let line = json!({ "standard": STANDARD, "version": VERSION, "event": event, "data": [data] });
    env::log_str(&format!("EVENT_JSON:{}", line));
}
