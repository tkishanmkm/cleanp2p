use std::env;
use std::path::PathBuf;
use std::sync::Arc;

use wayones_custody_signer::api::{build_gateway_router, serve_router, GatewayAppState};
use wayones_custody_signer::config::{
    GatewayConfig, PeerDaemonConfig, PeerEndpointConfig, SecretHexString, TlsMaterialPaths,
};
use wayones_custody_signer::mpc::{
    derive_child_from_package, export_account_extended_pubkey, run_complete_share_refresh,
    run_dkg_ceremony, run_lost_peer_repair_and_refresh,
};
use wayones_custody_signer::peer::{build_peer_router, PeerDaemonState};
use wayones_custody_signer::share_store::{
    load_public_key_package, save_public_key_package, seal_party_share, unseal_party_share,
    ShareKek,
};
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::HttpPeerTransport;

fn env_required(name: &str) -> Result<String, String> {
    env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("MISSING_REQUIRED_ENV:{name}"))
}

fn load_tls_from_env(prefix: &str) -> Result<Option<TlsMaterialPaths>, String> {
    let cert = env::var(format!("{prefix}_TLS_CERT_PEM")).ok().filter(|s| !s.trim().is_empty());
    let key = env::var(format!("{prefix}_TLS_KEY_PEM")).ok().filter(|s| !s.trim().is_empty());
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

fn load_kek_from_env(prefix: &str) -> Result<ShareKek, String> {
    if let Ok(path) = env::var(format!("{prefix}_KEK_FILE")) {
        if !path.trim().is_empty() {
            return ShareKek::from_file(PathBuf::from(path.trim()).as_path());
        }
    }
    let hex = env_required(&format!("{prefix}_KEK_HEX"))?;
    ShareKek::from_hex(&hex)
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
            let peer_auth_secret = SecretHexString {
                value: env_required("CUSTODY_PEER_AUTH_SECRET")?,
            };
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
                peer_auth_secret,
                share_dir,
                allowed_key_ids,
                state_db_path: state_db_path.clone(),
                tls: tls.clone(),
                production_mode,
            };
            cfg.validate()?;

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let state = Arc::new(PeerDaemonState::new(&cfg, kek, db));
            let router = build_peer_router(state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "gateway" => {
            let listen_addr =
                env::var("CUSTODY_GATEWAY_LISTEN").unwrap_or_else(|_| "127.0.0.1:9000".to_string());
            let hmac_secret = SecretHexString {
                value: env_required("CUSTODY_SIGNER_HMAC_SECRET")?,
            };
            let peer_auth_secret = SecretHexString {
                value: env_required("CUSTODY_PEER_AUTH_SECRET")?,
            };
            let allowed_key_ids: Vec<String> = env_required("CUSTODY_ALLOWED_KEY_IDS")?
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let peers_raw = env_required("CUSTODY_PEER_ENDPOINTS")?;
            let mut peers = Vec::new();
            for entry in peers_raw.split(',') {
                let mut parts = entry.trim().splitn(2, '=');
                let idx_str = parts.next().unwrap_or("").trim();
                let url = parts.next().unwrap_or("").trim();
                if idx_str.is_empty() || url.is_empty() {
                    return Err("INVALID_CUSTODY_PEER_ENDPOINTS_FORMAT".to_string());
                }
                let idx: u8 = idx_str
                    .parse()
                    .map_err(|_| "INVALID_PEER_ENDPOINT_INDEX".to_string())?;
                peers.push(PeerEndpointConfig {
                    party_index: idx,
                    base_url: url.to_string(),
                });
            }
            let threshold_required: u8 = env::var("CUSTODY_THRESHOLD")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(2);
            let state_db_path = PathBuf::from(env_required("CUSTODY_GATEWAY_STATE_DB")?);
            let production_mode = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
            let allow_insecure =
                env::var("CUSTODY_ALLOW_INSECURE_LOOPBACK").ok().as_deref() == Some("true");
            let tls = load_tls_from_env("CUSTODY_GATEWAY")?;

            let cfg = GatewayConfig {
                listen_addr: listen_addr.clone(),
                hmac_secret,
                peer_auth_secret: peer_auth_secret.clone(),
                allowed_key_ids,
                peers: peers.clone(),
                threshold_required,
                max_timestamp_drift_secs: 60,
                max_body_bytes: 262_144,
                state_db_path: state_db_path.clone(),
                tls: tls.clone(),
                allow_insecure_http_loopback: allow_insecure,
                production_mode,
            };
            cfg.validate()?;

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

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let transport: Arc<dyn wayones_custody_signer::transport::PeerTransport> =
                Arc::new(HttpPeerTransport::new(
                    &peers,
                    peer_auth_secret.value.clone(),
                    peer_ca.as_deref(),
                    client_id.as_deref(),
                )?);
            let gw_state = Arc::new(GatewayAppState {
                config: cfg,
                db,
                transport,
            });
            let router = build_gateway_router(gw_state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "ceremony-dkg" => {
            // Args: ceremony-dkg <key_id> <out_dir> <kek1_hex> <kek2_hex> <kek3_hex>
            if args.len() < 7 {
                return Err("USAGE: ceremony-dkg <key_id> <out_dir> <kek1_hex> <kek2_hex> <kek3_hex>".to_string());
            }
            let key_id = &args[2];
            let out_dir = PathBuf::from(&args[3]);
            let kek1 = ShareKek::from_hex(&args[4])?;
            let kek2 = ShareKek::from_hex(&args[5])?;
            let kek3 = ShareKek::from_hex(&args[6])?;
            let (parties, pkg) = run_dkg_ceremony(2, 3)?;
            let keks = [kek1, kek2, kek3];
            for (party, kek) in parties.iter().zip(keks.iter()) {
                let path = out_dir
                    .join(format!("peer-{}", party.party_index.as_u8()))
                    .join(format!("{key_id}.party{}.sealed.json", party.party_index.as_u8()));
                seal_party_share(key_id, party, kek, &path)?;
            }
            let pkg_path = out_dir.join(format!("{key_id}.public_package.json"));
            save_public_key_package(key_id, &pkg, &pkg_path)?;
            let xpub = export_account_extended_pubkey(&parties[0].pk, &parties[0].derivation_data.chain_code, false)?;
            let zpub = export_account_extended_pubkey(&parties[0].pk, &parties[0].derivation_data.chain_code, true)?;
            let sample0 = derive_child_from_package(&pkg, 0, &parties[0].derivation_data.chain_code)?;
            let root_eth = dkls23_secp256k1::compute_eth_address(&parties[0].pk);
            let root_tron = dkls23_secp256k1::compute_tron_address(&parties[0].pk);
            let root_btc = dkls23_secp256k1::compute_btc_address(&parties[0].pk);
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "keyId": key_id,
                    "threshold": 2,
                    "shareCount": 3,
                    "accountXpub": xpub,
                    "accountZpub": zpub,
                    "rootHotAddresses": {
                        "eth": root_eth,
                        "tron": root_tron,
                        "btc": root_btc,
                    },
                    "child0": {
                        "eth": sample0.eth_address,
                        "tron": sample0.tron_address,
                        "btc": sample0.btc_address,
                    }
                }))
                .unwrap_or_default()
            );
            Ok(())
        }
        "derive-address" => {
            if args.len() < 5 {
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
            let idx: u32 = args
                .get(5)
                .ok_or_else(|| "MISSING_INDEX".to_string())?
                .parse()
                .map_err(|_| "INVALID_INDEX".to_string())?;
            let pkg = load_public_key_package(key_id, &pkg_path)?;
            let bundle = derive_child_from_package(&pkg, idx, &cc)?;
            println!("{}", serde_json::to_string_pretty(&bundle).unwrap());
            Ok(())
        }
        "ceremony-refresh" => {
            if args.len() < 7 {
                return Err("USAGE: ceremony-refresh <key_id> <out_dir> <kek1_hex> <kek2_hex> <kek3_hex>".to_string());
            }
            let key_id = &args[2];
            let out_dir = PathBuf::from(&args[3]);
            let keks = [
                ShareKek::from_hex(&args[4])?,
                ShareKek::from_hex(&args[5])?,
                ShareKek::from_hex(&args[6])?,
            ];
            let mut parties = Vec::with_capacity(3);
            for idx in 1..=3u8 {
                let p = out_dir
                    .join(format!("peer-{idx}"))
                    .join(format!("{key_id}.party{idx}.sealed.json"));
                parties.push(unseal_party_share(&p, idx, key_id, &keks[(idx - 1) as usize])?);
            }
            let (refreshed, refreshed_pkg) = run_complete_share_refresh(&parties)?;
            for (party, kek) in refreshed.iter().zip(keks.iter()) {
                let p = out_dir
                    .join(format!("peer-{}", party.party_index.as_u8()))
                    .join(format!("{key_id}.party{}.sealed.json", party.party_index.as_u8()));
                seal_party_share(key_id, party, kek, &p)?;
            }
            save_public_key_package(
                key_id,
                &refreshed_pkg,
                &out_dir.join(format!("{key_id}.public_package.json")),
            )?;
            println!("{{\"status\":\"refreshed\",\"keyId\":\"{key_id}\"}}");
            Ok(())
        }
        "ceremony-repair" => {
            if args.len() < 9 {
                return Err("USAGE: ceremony-repair <key_id> <out_dir> <target_idx> <h1> <h2_idx> ... <kek1> <kek2> <kek3>".to_string());
            }
            let key_id = &args[2];
            let out_dir = PathBuf::from(&args[3]);
            let target_idx: u8 = args[4].parse().map_err(|_| "INVALID_TARGET_IDX")?;
            let keks = [
                ShareKek::from_hex(&args[5])?,
                ShareKek::from_hex(&args[6])?,
                ShareKek::from_hex(&args[7])?,
            ];
            let pkg = load_public_key_package(
                key_id,
                &out_dir.join(format!("{key_id}.public_package.json")),
            )?;
            let mut surviving = Vec::new();
            for idx in 1..=3u8 {
                if idx == target_idx {
                    continue;
                }
                let p = out_dir
                    .join(format!("peer-{idx}"))
                    .join(format!("{key_id}.party{idx}.sealed.json"));
                surviving.push(unseal_party_share(&p, idx, key_id, &keks[(idx - 1) as usize])?);
            }
            let refs: Vec<_> = surviving.iter().collect();
            let (repaired_all, repaired_pkg) =
                run_lost_peer_repair_and_refresh(&refs, &pkg, target_idx)?;
            for (party, kek) in repaired_all.iter().zip(keks.iter()) {
                let p = out_dir
                    .join(format!("peer-{}", party.party_index.as_u8()))
                    .join(format!("{key_id}.party{}.sealed.json", party.party_index.as_u8()));
                seal_party_share(key_id, party, kek, &p)?;
            }
            save_public_key_package(
                key_id,
                &repaired_pkg,
                &out_dir.join(format!("{key_id}.public_package.json")),
            )?;
            println!("{{\"status\":\"repaired_and_refreshed\",\"target\":{target_idx},\"keyId\":\"{key_id}\"}}");
            Ok(())
        }
        _ => {
            println!("wayones-custody-signer commands: peer | gateway | ceremony-dkg | ceremony-refresh | ceremony-repair | derive-address");
            Ok(())
        }
    }
}
