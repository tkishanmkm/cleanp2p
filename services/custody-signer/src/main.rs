use std::collections::{BTreeMap, HashSet};
use std::env;
use std::path::PathBuf;
use std::sync::Arc;

use wayones_custody_signer::api::{build_gateway_router, serve_router, GatewayAppState};
use wayones_custody_signer::config::{
    GatewayConfig, PeerDaemonConfig, PeerEndpointConfig, SecretHexString, TlsMaterialPaths,
    TrustedPeerIdentity,
};
use wayones_custody_signer::mpc::derive_child_from_package;
use wayones_custody_signer::peer::{build_peer_router, PeerDaemonState};
use wayones_custody_signer::share_store::{
    load_public_key_package, save_public_key_package, ShareKek,
};
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::{
    coordinate_distributed_dkg, coordinate_distributed_refresh, coordinate_distributed_repair,
    HttpPeerTransport, PeerTransport,
};

fn env_required(name: &str) -> Result<String, String> {
    env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("MISSING_REQUIRED_ENV:{name}"))
}

fn load_secret_from_file_or_env(prefix: &str) -> Result<SecretHexString, String> {
    if let Ok(path) = env::var(format!("{prefix}_FILE")) {
        if !path.trim().is_empty() {
            let content = std::fs::read_to_string(path.trim())
                .map_err(|e| format!("{prefix}_FILE_READ_FAILED:{e}"))?;
            return Ok(SecretHexString {
                value: content.trim().to_string(),
            });
        }
    }
    Ok(SecretHexString {
        value: env_required(&format!("{prefix}_HEX"))?,
    })
}

fn load_kek_from_env(prefix: &str) -> Result<ShareKek, String> {
    if let Ok(path) = env::var(format!("{prefix}_KEK_FILE")) {
        if !path.trim().is_empty() {
            return ShareKek::from_file(PathBuf::from(path.trim()).as_path());
        }
    }
    let hex = env_required(&format!("{prefix}_KEK_HEX"))?;
    ShareKek::from_hex(&hex)
}

fn load_tls_from_env(prefix: &str) -> Result<Option<TlsMaterialPaths>, String> {
    let cert = env::var(format!("{prefix}_TLS_CERT_PEM"))
        .ok()
        .filter(|s| !s.trim().is_empty());
    let key = env::var(format!("{prefix}_TLS_KEY_PEM"))
        .ok()
        .filter(|s| !s.trim().is_empty());
    match (cert, key) {
        (Some(c), Some(k)) => {
            let client_ca = env::var(format!("{prefix}_TLS_CLIENT_CA_PEM"))
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from);
            Ok(Some(TlsMaterialPaths {
                cert_pem_path: PathBuf::from(c),
                key_pem_path: PathBuf::from(k),
                client_ca_pem_path: client_ca,
            }))
        }
        (None, None) => Ok(None),
        _ => Err(format!("{prefix}_TLS_CONFIG_PARTIAL")),
    }
}

fn parse_kv_map(raw: &str) -> Result<BTreeMap<String, String>, String> {
    let mut map = BTreeMap::new();
    for entry in raw.split(',') {
        let t = entry.trim();
        if t.is_empty() {
            continue;
        }
        let mut parts = t.splitn(2, '=');
        let k = parts.next().unwrap_or("").trim();
        let v = parts.next().unwrap_or("").trim();
        if k.is_empty() || v.is_empty() {
            return Err("INVALID_KEY_VALUE_MAP_ENTRY".to_string());
        }
        map.insert(k.to_string(), v.to_string());
    }
    Ok(map)
}

/// Parses peer directory env format:
/// `1=<url>|<ed25519_pk_hex>|<box_pk_hex>[|<tls_san>],2=...`
fn parse_peer_endpoints(raw: &str) -> Result<Vec<PeerEndpointConfig>, String> {
    let mut list = Vec::new();
    for entry in raw.split(',') {
        let t = entry.trim();
        if t.is_empty() {
            continue;
        }
        let mut eq = t.splitn(2, '=');
        let idx: u8 = eq
            .next()
            .unwrap_or("")
            .trim()
            .parse()
            .map_err(|_| "INVALID_PEER_INDEX".to_string())?;
        let rest = eq.next().unwrap_or("").trim();
        let parts: Vec<&str> = rest.split('|').collect();
        if parts.len() < 3 {
            return Err("INVALID_PEER_ENDPOINT_FORMAT:expected index=url|ed25519_pk|box_pk[|tls_san]".to_string());
        }
        list.push(PeerEndpointConfig {
            party_index: idx,
            base_url: parts[0].trim().to_string(),
            ed25519_pubkey_hex: parts[1].trim().to_string(),
            box_pubkey_hex: parts[2].trim().to_string(),
            expected_tls_san: parts.get(3).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        });
    }
    Ok(list)
}

fn build_gateway_transport_from_env(
    peers: &[PeerEndpointConfig],
    gateway_ed25519_seed_hex: &str,
) -> Result<Arc<dyn PeerTransport>, String> {
    let peer_ca = env::var("CUSTODY_PEER_CA_CERT_PEM")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|p| std::fs::read(p).map_err(|e| format!("PEER_CA_READ_FAILED:{e}")))
        .transpose()?;
    let client_id = env::var("CUSTODY_PEER_CLIENT_IDENTITY_PEM")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|p| std::fs::read(p).map_err(|e| format!("PEER_CLIENT_ID_READ_FAILED:{e}")))
        .transpose()?;

    Ok(Arc::new(HttpPeerTransport::new(
        peers,
        gateway_ed25519_seed_hex,
        peer_ca.as_deref(),
        client_id.as_deref(),
    )?))
}

#[tokio::main]
async fn main() {
    if let Err(err) = real_main().await {
        eprintln!("CUSTODY_SIGNER_FATAL: {err}");
        std::process::exit(1);
    }
}

async fn real_main() -> Result<(), String> {
    let args: Vec<String> = env::args().collect();
    let subcmd = args.get(1).map(String::as_str).unwrap_or("help");

    match subcmd {
        "peer" => {
            let party_index: u8 = env_required("CUSTODY_PEER_INDEX")?
                .parse()
                .map_err(|_| "INVALID_CUSTODY_PEER_INDEX".to_string())?;
            let listen_addr = env::var("CUSTODY_PEER_LISTEN")
                .unwrap_or_else(|_| format!("127.0.0.1:{}", 9100 + u16::from(party_index)));

            // KEK, Ed25519 signing key, and box privkey are NEVER accepted on CLI args.
            let peer_ed25519_signing_key_hex =
                load_secret_from_file_or_env("CUSTODY_PEER_ED25519_KEY")?;
            let peer_box_privkey_hex =
                load_secret_from_file_or_env("CUSTODY_PEER_BOX_PRIVKEY")?;
            let trusted_gateway_ed25519_pubkey_hex =
                env_required("CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX")?;
            let expected_gateway_tls_san = env::var("CUSTODY_EXPECTED_GATEWAY_TLS_SAN")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            let peer_dir_raw = env_required("CUSTODY_PEER_DIRECTORY")?;
            let mut peer_directory = BTreeMap::new();
            for p in parse_peer_endpoints(&peer_dir_raw)? {
                peer_directory.insert(
                    p.party_index,
                    TrustedPeerIdentity {
                        party_index: p.party_index,
                        ed25519_pubkey_hex: p.ed25519_pubkey_hex,
                        box_pubkey_hex: p.box_pubkey_hex,
                    },
                );
            }

            let trusted_attestor_pubkeys =
                parse_kv_map(&env_required("CUSTODY_TRUSTED_ATTESTOR_PUBKEYS")?)?;
            let revoked_attestation_ids: HashSet<String> = env::var("CUSTODY_REVOKED_ATTESTATIONS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();

            let share_dir = PathBuf::from(env_required("CUSTODY_PEER_SHARE_DIR")?);
            let allowed_key_ids: Vec<String> = env_required("CUSTODY_ALLOWED_KEY_IDS")?
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let state_db_path = PathBuf::from(env_required("CUSTODY_PEER_STATE_DB")?);
            let production_mode = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
            let tls = load_tls_from_env("CUSTODY_PEER")?;
            let kek = load_kek_from_env("CUSTODY_PEER")?;

            let cfg = PeerDaemonConfig {
                party_index,
                listen_addr: listen_addr.clone(),
                peer_ed25519_signing_key_hex,
                peer_box_privkey_hex,
                trusted_gateway_ed25519_pubkey_hex,
                expected_gateway_tls_san,
                peer_directory,
                trusted_attestor_pubkeys,
                revoked_attestation_ids,
                share_dir,
                allowed_key_ids,
                state_db_path: state_db_path.clone(),
                tls: tls.clone(),
                production_mode,
            };
            cfg.validate()?;

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let state = Arc::new(PeerDaemonState::new(&cfg, kek, db)?);
            let router = build_peer_router(state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "gateway" => {
            let listen_addr = env::var("CUSTODY_GATEWAY_LISTEN")
                .unwrap_or_else(|_| "127.0.0.1:9000".to_string());
            let hmac_secret = SecretHexString {
                value: env_required("CUSTODY_SIGNER_HMAC_SECRET")?,
            };
            let gateway_ed25519_signing_key_hex =
                load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let trusted_attestor_pubkeys =
                parse_kv_map(&env_required("CUSTODY_TRUSTED_ATTESTOR_PUBKEYS")?)?;
            let revoked_attestation_ids: HashSet<String> = env::var("CUSTODY_REVOKED_ATTESTATIONS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let allowed_key_ids: Vec<String> = env_required("CUSTODY_ALLOWED_KEY_IDS")?
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let threshold_required: u8 = env::var("CUSTODY_THRESHOLD")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(2);
            let state_db_path = PathBuf::from(env_required("CUSTODY_GATEWAY_STATE_DB")?);
            let production_mode = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
            let allow_insecure =
                env::var("CUSTODY_ALLOW_INSECURE_LOOPBACK").ok().as_deref() == Some("true");
            let expected_client_sans: Vec<String> = env::var("CUSTODY_GATEWAY_CLIENT_SANS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let tls = load_tls_from_env("CUSTODY_GATEWAY")?;

            let cfg = GatewayConfig {
                listen_addr: listen_addr.clone(),
                hmac_secret,
                gateway_ed25519_signing_key_hex: gateway_ed25519_signing_key_hex.clone(),
                trusted_attestor_pubkeys,
                revoked_attestation_ids,
                allowed_key_ids,
                peers: peers.clone(),
                threshold_required,
                max_timestamp_drift_secs: 60,
                max_body_bytes: 262_144,
                state_db_path: state_db_path.clone(),
                tls: tls.clone(),
                expected_client_sans,
                allow_insecure_http_loopback: allow_insecure,
                production_mode,
            };
            cfg.validate()?;

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let transport =
                build_gateway_transport_from_env(&peers, &gateway_ed25519_signing_key_hex.value)?;
            let gw_state = Arc::new(GatewayAppState {
                config: cfg,
                db,
                transport,
            });
            let router = build_gateway_router(gw_state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "distributed-dkg" => {
            // Usage: distributed-dkg <key_id> <out_public_package_json>
            // Zero KEKs or private shares are touched here; peers seal only their own local share!
            if args.len() < 4 {
                return Err("USAGE: distributed-dkg <key_id> <out_public_package_json>".to_string());
            }
            let key_id = &args[2];
            let pkg_out = PathBuf::from(&args[3]);
            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let party_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport = build_gateway_transport_from_env(&peers, &gw_key.value)?;
            let result = coordinate_distributed_dkg(&transport, &party_indices, 2, key_id).await?;
            save_public_key_package(key_id, &result.public_package, &pkg_out)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "mode": "distributed-dkg",
                    "keyId": result.key_id,
                    "pkHex": result.pk_hex,
                    "chainCodeHex": result.chain_code_hex,
                    "accountXpub": result.account_xpub,
                    "accountZpub": result.account_zpub,
                    "rootHotAddresses": {
                        "eth": result.root_eth_address,
                        "tron": result.root_tron_address,
                        "btc": result.root_btc_address,
                    }
                }))
                .unwrap_or_default()
            );
            Ok(())
        }
        "distributed-refresh" => {
            if args.len() < 4 {
                return Err("USAGE: distributed-refresh <key_id> <out_public_package_json>".to_string());
            }
            let key_id = &args[2];
            let pkg_out = PathBuf::from(&args[3]);
            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let party_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport = build_gateway_transport_from_env(&peers, &gw_key.value)?;
            let result = coordinate_distributed_refresh(&transport, &party_indices, key_id).await?;
            save_public_key_package(key_id, &result.public_package, &pkg_out)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "mode": "distributed-refresh",
                    "keyId": result.key_id,
                    "pkHex": result.pk_hex,
                    "chainCodeHex": result.chain_code_hex,
                }))
                .unwrap_or_default()
            );
            Ok(())
        }
        "distributed-repair" => {
            // Usage: distributed-repair <key_id> <target_idx> <helpers_csv> <public_package_json>
            if args.len() < 6 {
                return Err("USAGE: distributed-repair <key_id> <target_idx> <helpers_csv> <public_package_json>".to_string());
            }
            let key_id = &args[2];
            let target: u8 = args[3].parse().map_err(|_| "INVALID_TARGET_IDX")?;
            let helpers: Vec<u8> = args[4]
                .split(',')
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().parse::<u8>().map_err(|_| "INVALID_HELPER_IDX".to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            let pkg_path = PathBuf::from(&args[5]);
            let existing_pkg = load_public_key_package(key_id, &pkg_path)?;

            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let all_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport = build_gateway_transport_from_env(&peers, &gw_key.value)?;
            let result = coordinate_distributed_repair(
                &transport,
                &all_indices,
                &helpers,
                target,
                key_id,
                &existing_pkg,
            )
            .await?;
            save_public_key_package(key_id, &result.public_package, &pkg_path)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "mode": "distributed-repair",
                    "target": target,
                    "keyId": result.key_id,
                    "pkHex": result.pk_hex,
                }))
                .unwrap_or_default()
            );
            Ok(())
        }
        "derive-address" => {
            if args.len() < 6 {
                return Err("USAGE: derive-address <key_id> <pkg_path> <chain_code_hex> <index>".to_string());
            }
            let key_id = &args[2];
            let pkg_path = PathBuf::from(&args[3]);
            let cc_bytes = hex::decode(args[4].trim()).map_err(|_| "INVALID_CHAIN_CODE_HEX")?;
            if cc_bytes.len() != 32 {
                return Err("CHAIN_CODE_MUST_BE_32_BYTES".to_string());
            }
            let mut cc = [0u8; 32];
            cc.copy_from_slice(&cc_bytes);
            let idx: u32 = args[5].parse().map_err(|_| "INVALID_INDEX")?;
            let pkg = load_public_key_package(key_id, &pkg_path)?;
            let bundle = derive_child_from_package(&pkg, idx, &cc)?;
            println!("{}", serde_json::to_string_pretty(&bundle).unwrap());
            Ok(())
        }
        _ => {
            println!("wayones-custody-signer commands: peer | gateway | distributed-dkg | distributed-refresh | distributed-repair | derive-address");
            Ok(())
        }
    }
}
