#[cfg(feature = "pkcs11-hsm")]
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::fs::OpenOptions;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use wayones_custody_signer::api::{build_gateway_router, serve_router, GatewayAppState};
use wayones_custody_signer::config::{
    ed25519_pubkey_hex_from_seed_hex, validate_peer_endpoint_set, GatewayConfig, PeerDaemonConfig,
    PeerEndpointConfig, SecretHexString, TlsMaterialPaths, TrustedPeerIdentity,
};
use wayones_custody_signer::mpc::derive_child_from_package;
use wayones_custody_signer::peer::{build_peer_router, PeerDaemonState};
#[cfg(feature = "pkcs11-hsm")]
use wayones_custody_signer::share_store::import_cloudflare_dkg_share_with_unwrapper;
use wayones_custody_signer::share_store::{
    load_public_key_package, save_public_key_package, ShareKek, ShareKeyProtectionMode,
    ShareProtectionProvider,
};
use wayones_custody_signer::signing_plan::SupabaseSigningPlanProvider;
#[cfg(feature = "pkcs11-hsm")]
use wayones_custody_signer::state::DkgShareImportReceipt;
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::{
    coordinate_distributed_dkg, coordinate_distributed_refresh, coordinate_distributed_repair,
    CloudflareDkgRelayTransport, CloudflareWorkerEndpoint, HttpPeerTransport, PeerTransport,
};
use zeroize::Zeroizing;

fn validate_import_private_directory(path: &std::path::Path, code: &str) -> Result<(), String> {
    use std::path::Component;
    if !path.is_absolute() {
        return Err(format!("{code}_PATH_MUST_BE_ABSOLUTE"));
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => current.push(prefix.as_os_str()),
            Component::RootDir => current.push(component.as_os_str()),
            Component::Normal(part) => {
                current.push(part);
                let metadata = std::fs::symlink_metadata(&current)
                    .map_err(|_| format!("{code}_PATH_COMPONENT_MISSING"))?;
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    return Err(format!("{code}_PATH_COMPONENT_UNSAFE"));
                }
            }
            Component::CurDir | Component::ParentDir => {
                return Err(format!("{code}_PATH_COMPONENT_NONCANONICAL"));
            }
        }
    }
    let metadata = std::fs::symlink_metadata(path).map_err(|_| format!("{code}_MISSING"))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!("{code}_UNSAFE"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
            return Err(format!("{code}_NOT_PRIVATE"));
        }
    }
    Ok(())
}

#[cfg(feature = "pkcs11-hsm")]
fn open_peer_import_state() -> Result<DurableState, String> {
    if env::var("CUSTODY_ENV").ok().as_deref() != Some("production") {
        return Err("CUSTODY_DKG_IMPORT_PRODUCTION_MODE_REQUIRED".to_string());
    }
    let path = PathBuf::from(env_required("CUSTODY_PEER_STATE_DB")?);
    if !path.is_absolute() {
        return Err("CUSTODY_PEER_STATE_DB_PATH_MUST_BE_ABSOLUTE".to_string());
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "CUSTODY_PEER_STATE_DB_PARENT_REQUIRED".to_string())?;
    validate_import_private_directory(parent, "CUSTODY_PEER_STATE_DB_PARENT")?;
    let metadata = std::fs::symlink_metadata(&path)
        .map_err(|_| "CUSTODY_PEER_STATE_DB_MUST_ALREADY_EXIST".to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("CUSTODY_PEER_STATE_DB_NOT_REGULAR_FILE".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o7777 != 0o600 {
            return Err("CUSTODY_PEER_STATE_DB_NOT_PRIVATE".to_string());
        }
    }
    DurableState::open(&path)
}

#[cfg(feature = "pkcs11-hsm")]
fn validate_import_output_path(
    path: &std::path::Path,
    configured_share_dir: &std::path::Path,
) -> Result<(), String> {
    if !path.is_absolute() || !configured_share_dir.is_absolute() {
        return Err("CUSTODY_DKG_IMPORT_OUTPUT_PATH_MUST_BE_ABSOLUTE".to_string());
    }
    validate_import_private_directory(configured_share_dir, "CUSTODY_PEER_SHARE_DIR")?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "CUSTODY_DKG_IMPORT_OUTPUT_PARENT_REQUIRED".to_string())?;
    if parent != configured_share_dir {
        return Err("CUSTODY_DKG_IMPORT_OUTPUT_OUTSIDE_CONFIGURED_SHARE_DIR".to_string());
    }
    Ok(())
}

#[cfg(feature = "pkcs11-hsm")]
fn import_output_exists(path: &std::path::Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("CUSTODY_DKG_IMPORT_OUTPUT_METADATA_FAILED".to_string()),
    }
}

#[cfg(feature = "pkcs11-hsm")]
fn sha256_private_regular_file(path: &std::path::Path) -> Result<String, String> {
    const MAX_BYTES: u64 = 4 * 1024 * 1024;
    let before = std::fs::symlink_metadata(path)
        .map_err(|_| "CUSTODY_DKG_IMPORT_SEALED_FILE_MISSING".to_string())?;
    if before.file_type().is_symlink() || !before.is_file() || before.len() > MAX_BYTES {
        return Err("CUSTODY_DKG_IMPORT_SEALED_FILE_INVALID".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.uid() != unsafe { libc::geteuid() } || before.mode() & 0o7777 != 0o600 {
            return Err("CUSTODY_DKG_IMPORT_SEALED_FILE_NOT_PRIVATE".to_string());
        }
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options
        .open(path)
        .map_err(|_| "CUSTODY_DKG_IMPORT_SEALED_FILE_OPEN_FAILED".to_string())?;
    let opened = file
        .metadata()
        .map_err(|_| "CUSTODY_DKG_IMPORT_SEALED_FILE_METADATA_FAILED".to_string())?;
    if !opened.is_file() || opened.len() != before.len() || opened.len() > MAX_BYTES {
        return Err("CUSTODY_DKG_IMPORT_SEALED_FILE_CHANGED".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if opened.uid() != unsafe { libc::geteuid() } || opened.mode() & 0o7777 != 0o600 {
            return Err("CUSTODY_DKG_IMPORT_SEALED_FILE_NOT_PRIVATE".to_string());
        }
    }
    let mut bytes = Vec::with_capacity(opened.len() as usize);
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "CUSTODY_DKG_IMPORT_SEALED_FILE_READ_FAILED".to_string())?;
    if bytes.len() as u64 != opened.len() {
        return Err("CUSTODY_DKG_IMPORT_SEALED_FILE_CHANGED".to_string());
    }
    Ok(hex::encode(Sha256::digest(&bytes)))
}

/// Apply process-level protections before reading any production secrets.
/// Production signer deployments are Linux-only until equivalent protections
/// are implemented and independently verified on another operating system.
fn harden_production_process() -> Result<(), String> {
    if env::var("CUSTODY_ENV").ok().as_deref() != Some("production") {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let limits = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: setrlimit receives a valid pointer to an initialized rlimit.
        if unsafe { libc::setrlimit(libc::RLIMIT_CORE, &limits) } != 0 {
            return Err(format!(
                "CUSTODY_PRODUCTION_CORE_DUMP_DISABLE_FAILED:{}",
                std::io::Error::last_os_error()
            ));
        }
        // SAFETY: PR_SET_DUMPABLE with zero disables dumpability for this process.
        if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 {
            return Err(format!(
                "CUSTODY_PRODUCTION_DUMPABILITY_DISABLE_FAILED:{}",
                std::io::Error::last_os_error()
            ));
        }
        // SAFETY: umask changes the calling process's file creation mask only.
        unsafe { libc::umask(0o077) };
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("CUSTODY_PRODUCTION_REQUIRES_LINUX_PROCESS_DUMP_PROTECTIONS".to_string())
    }
}
fn validate_private_state_db_path(path: &std::path::Path, code: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("{code}_PARENT_REQUIRED"))?;
    validate_import_private_directory(parent, &format!("{code}_PARENT"))?;
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(format!("{code}_NOT_REGULAR_FILE"));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o7777 != 0o600
                {
                    return Err(format!("{code}_NOT_PRIVATE"));
                }
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(format!("{code}_METADATA_FAILED")),
    }
}

fn validate_peer_preflight_paths(cfg: &PeerDaemonConfig) -> Result<(), String> {
    use std::path::Component;

    fn reject_symlink_components(path: &std::path::Path, code: &str) -> Result<(), String> {
        if !path.is_absolute() {
            return Err(format!("{code}_PATH_MUST_BE_ABSOLUTE"));
        }
        let mut current = PathBuf::new();
        let components: Vec<_> = path.components().collect();
        for (index, component) in components.iter().enumerate() {
            if index + 1 == components.len() {
                break;
            }
            match component {
                Component::Prefix(prefix) => current.push(prefix.as_os_str()),
                Component::RootDir => current.push(component.as_os_str()),
                Component::Normal(part) => {
                    current.push(part);
                    let metadata = std::fs::symlink_metadata(&current)
                        .map_err(|_| format!("{code}_PATH_COMPONENT_MISSING"))?;
                    if metadata.file_type().is_symlink() || !metadata.is_dir() {
                        return Err(format!("{code}_UNSAFE_PATH_COMPONENT"));
                    }
                }
                Component::CurDir | Component::ParentDir => {
                    return Err(format!("{code}_NON_CANONICAL_PATH"));
                }
            }
        }
        Ok(())
    }

    fn regular_file(
        path: &std::path::Path,
        code: &str,
        private: bool,
        exact_mode: Option<u32>,
    ) -> Result<(), String> {
        reject_symlink_components(path, code)?;
        let metadata = std::fs::symlink_metadata(path).map_err(|_| format!("{code}_MISSING"))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!("{code}_NOT_REGULAR_FILE"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let uid = metadata.uid();
            if private && uid != unsafe { libc::geteuid() } {
                return Err(format!("{code}_OWNER_MISMATCH"));
            }
            if !private && uid != 0 && uid != unsafe { libc::geteuid() } {
                return Err(format!("{code}_OWNER_MISMATCH"));
            }
            let mode = metadata.mode() & 0o7777;
            if let Some(expected) = exact_mode {
                if mode != expected {
                    return Err(format!("{code}_MODE_MUST_BE_{expected:04o}"));
                }
            } else if private && mode & 0o077 != 0 {
                return Err(format!("{code}_PERMISSIONS_TOO_OPEN"));
            }
        }
        #[cfg(not(unix))]
        let _ = (private, exact_mode);
        Ok(())
    }

    validate_import_private_directory(&cfg.share_dir, "CUSTODY_PEER_SHARE_DIR")?;
    let state_parent = cfg
        .state_db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "CUSTODY_PEER_STATE_DIRECTORY_REQUIRED".to_string())?;
    validate_import_private_directory(state_parent, "CUSTODY_PEER_STATE_DIRECTORY")?;
    match std::fs::symlink_metadata(&cfg.state_db_path) {
        Ok(_) => regular_file(
            &cfg.state_db_path,
            "CUSTODY_PEER_STATE_DB",
            true,
            Some(0o600),
        )?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("CUSTODY_PEER_STATE_DB_METADATA_FAILED".to_string()),
    }

    let tls = cfg
        .tls
        .as_ref()
        .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_TLS".to_string())?;
    regular_file(
        &tls.cert_pem_path,
        "CUSTODY_PEER_TLS_CERT",
        false,
        Some(0o440),
    )?;
    regular_file(&tls.key_pem_path, "CUSTODY_PEER_TLS_KEY", true, Some(0o400))?;
    let client_ca = tls
        .client_ca_pem_path
        .as_ref()
        .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_MTLS_CLIENT_CA".to_string())?;
    regular_file(client_ca, "CUSTODY_PEER_TLS_CLIENT_CA", false, Some(0o440))?;
    Ok(())
}

fn env_required(name: &str) -> Result<String, String> {
    env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("MISSING_REQUIRED_ENV:{name}"))
}

fn select_secret_source(
    prefix: &str,
    file_path: Option<String>,
    inline_hex_present: bool,
    production: bool,
) -> Result<Option<String>, String> {
    let file_path = file_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if production {
        if inline_hex_present {
            return Err(format!(
                "CUSTODY_PRODUCTION_INLINE_SECRET_FORBIDDEN:{prefix}"
            ));
        }
        return file_path
            .map(Some)
            .ok_or_else(|| format!("CUSTODY_PRODUCTION_SECRET_FILE_REQUIRED:{prefix}"));
    }
    Ok(file_path)
}

fn read_secret_file(
    path: &str,
    prefix: &str,
    production: bool,
) -> Result<Zeroizing<String>, String> {
    let path = PathBuf::from(path.trim());
    if path.as_os_str().is_empty() {
        return Err(format!("{prefix}_FILE_PATH_EMPTY"));
    }
    if production && !path.is_absolute() {
        return Err(format!(
            "CUSTODY_PRODUCTION_SECRET_PATH_NOT_ABSOLUTE:{prefix}"
        ));
    }

    #[cfg(target_os = "linux")]
    if production {
        use std::os::unix::fs::MetadataExt;
        let canonical = std::fs::canonicalize(&path)
            .map_err(|_| format!("{prefix}_FILE_CANONICALIZE_FAILED"))?;
        if canonical != path {
            return Err(format!(
                "CUSTODY_PRODUCTION_SECRET_PATH_NOT_CANONICAL:{prefix}"
            ));
        }
        let mut parent = path.parent();
        while let Some(directory) = parent {
            let metadata = std::fs::symlink_metadata(directory)
                .map_err(|_| format!("CUSTODY_PRODUCTION_SECRET_PARENT_INVALID:{prefix}"))?;
            if !metadata.file_type().is_dir() {
                return Err(format!("CUSTODY_PRODUCTION_SECRET_PARENT_INVALID:{prefix}"));
            }
            let uid = metadata.uid();
            let mode = metadata.mode() & 0o7777;
            if uid != 0 && uid != unsafe { libc::geteuid() } {
                return Err(format!(
                    "CUSTODY_PRODUCTION_SECRET_PARENT_OWNER_INVALID:{prefix}"
                ));
            }
            if mode & 0o022 != 0 && !(uid == 0 && mode & 0o1000 != 0) {
                return Err(format!(
                    "CUSTODY_PRODUCTION_SECRET_PARENT_PERMISSIONS_INVALID:{prefix}"
                ));
            }
            parent = directory.parent();
        }
    }
    #[cfg(not(target_os = "linux"))]
    if production {
        return Err("CUSTODY_PRODUCTION_SECRET_FILE_REQUIRES_LINUX".to_string());
    }

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    if production {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options
        .open(&path)
        .map_err(|_| format!("{prefix}_FILE_READ_FAILED"))?;
    let metadata = file
        .metadata()
        .map_err(|_| format!("{prefix}_FILE_METADATA_FAILED"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 4096 {
        return Err(format!("{prefix}_FILE_TYPE_OR_SIZE_INVALID"));
    }

    #[cfg(target_os = "linux")]
    if production {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } {
            return Err(format!("CUSTODY_PRODUCTION_SECRET_OWNER_MISMATCH:{prefix}"));
        }
        if metadata.mode() & 0o077 != 0 {
            return Err(format!(
                "CUSTODY_PRODUCTION_SECRET_PERMISSIONS_TOO_BROAD:{prefix}"
            ));
        }
    }

    let mut content = Zeroizing::new(String::new());
    file.take(4097)
        .read_to_string(&mut content)
        .map_err(|_| format!("{prefix}_FILE_READ_OR_ENCODING_FAILED"))?;
    if content.len() > 4096 || content.trim().is_empty() {
        return Err(format!("{prefix}_FILE_CONTENT_INVALID"));
    }
    Ok(Zeroizing::new(content.trim().to_string()))
}

fn load_secret_from_file_or_env(prefix: &str) -> Result<SecretHexString, String> {
    let production = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
    let file_path = env::var(format!("{prefix}_FILE")).ok();
    let inline_hex_present = env::var_os(format!("{prefix}_HEX")).is_some();
    if let Some(path) = select_secret_source(prefix, file_path, inline_hex_present, production)? {
        let value = read_secret_file(&path, prefix, production)?;
        return Ok(SecretHexString {
            value: value.to_string(),
        });
    }
    let value = Zeroizing::new(env_required(&format!("{prefix}_HEX"))?);
    Ok(SecretHexString {
        value: value.to_string(),
    })
}

fn load_kek_for_test_env(prefix: &str) -> Result<ShareKek, String> {
    if let Ok(path) = env::var(format!("{prefix}_KEK_FILE")) {
        if !path.trim().is_empty() {
            return ShareKek::from_file(PathBuf::from(path.trim()).as_path());
        }
    }
    let hex = Zeroizing::new(env_required(&format!("{prefix}_KEK_HEX"))?);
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

pub fn parse_kv_map(raw: &str) -> Result<BTreeMap<String, String>, String> {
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
        if map.contains_key(k) {
            return Err(format!("CUSTODY_DUPLICATE_MAP_KEY:{k}"));
        }
        map.insert(k.to_string(), v.to_string());
    }
    Ok(map)
}

/// Parses peer directory env format:
/// `1=<url>|<ed25519_pk_hex>|<box_pk_hex>[|<tls_san>],2=...`
/// Fails immediately on duplicate party indices, duplicate URLs, or duplicate keys.
pub fn parse_peer_endpoints(raw: &str) -> Result<Vec<PeerEndpointConfig>, String> {
    let mut list = Vec::new();
    let mut seen_indices = HashSet::new();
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
        if idx == 0 || !seen_indices.insert(idx) {
            return Err("CUSTODY_DUPLICATE_OR_ZERO_PEER_INDEX".to_string());
        }
        let rest = eq.next().unwrap_or("").trim();
        let parts: Vec<&str> = rest.split('|').collect();
        if parts.len() < 3 {
            return Err(
                "INVALID_PEER_ENDPOINT_FORMAT:expected index=url|ed25519_pk|box_pk[|tls_san]"
                    .to_string(),
            );
        }
        list.push(PeerEndpointConfig {
            party_index: idx,
            base_url: parts[0].trim().to_string(),
            ed25519_pubkey_hex: parts[1].trim().to_string(),
            box_pubkey_hex: parts[2].trim().to_string(),
            expected_tls_san: parts
                .get(3)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        });
    }
    Ok(list)
}

type CeremonyTlsMaterial = (Option<Vec<u8>>, Option<Vec<u8>>);

fn validate_ceremony_environment(
    peers: &[PeerEndpointConfig],
    gateway_ed25519_seed_hex: &str,
) -> Result<CeremonyTlsMaterial, String> {
    let production_mode = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
    let allow_insecure =
        env::var("CUSTODY_ALLOW_INSECURE_LOOPBACK").ok().as_deref() == Some("true");
    let gw_pub = ed25519_pubkey_hex_from_seed_hex(gateway_ed25519_seed_hex)
        .map_err(|_| "CUSTODY_GATEWAY_ED25519_KEY_INVALID".to_string())?;

    if production_mode && allow_insecure {
        return Err("CUSTODY_PRODUCTION_FORBIDS_INSECURE_HTTP".to_string());
    }
    validate_peer_endpoint_set(peers, &gw_pub, 2, production_mode, allow_insecure)?;

    let ca_path = env::var("CUSTODY_PEER_CA_CERT_PEM")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let client_id_path = env::var("CUSTODY_PEER_CLIENT_IDENTITY_PEM")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    if production_mode {
        if ca_path.is_none() {
            return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_CA_CERT".to_string());
        }
        if client_id_path.is_none() {
            return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_CLIENT_IDENTITY".to_string());
        }
    }

    let ca_bytes = ca_path
        .map(|p| std::fs::read(p).map_err(|e| format!("PEER_CA_READ_FAILED:{e}")))
        .transpose()?;
    let client_bytes = client_id_path
        .map(|p| std::fs::read(p).map_err(|e| format!("PEER_CLIENT_ID_READ_FAILED:{e}")))
        .transpose()?;

    Ok((ca_bytes, client_bytes))
}

fn build_gateway_transport_from_env(
    peers: &[PeerEndpointConfig],
    gateway_ed25519_seed_hex: &str,
    ca_path: Option<&PathBuf>,
    client_id_path: Option<&PathBuf>,
) -> Result<Arc<dyn PeerTransport>, String> {
    let peer_ca = ca_path
        .map(|p| std::fs::read(p).map_err(|e| format!("PEER_CA_READ_FAILED:{e}")))
        .transpose()?;
    let client_id = client_id_path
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

fn validate_gateway_preflight_paths(
    tls: Option<&TlsMaterialPaths>,
    peer_ca_path: Option<&PathBuf>,
    peer_client_identity_path: Option<&PathBuf>,
) -> Result<(), String> {
    use std::fs;
    use std::path::Component;

    fn validate_path_components(path: &std::path::Path, code: &str) -> Result<(), String> {
        if !path.is_absolute() {
            return Err(format!("{code}_PATH_MUST_BE_ABSOLUTE"));
        }
        let mut current = PathBuf::new();
        let components: Vec<_> = path.components().collect();
        for (index, component) in components.iter().enumerate() {
            match component {
                Component::RootDir => current.push(std::path::MAIN_SEPARATOR.to_string()),
                Component::Normal(part) => {
                    if index + 1 == components.len() {
                        break;
                    }
                    current.push(part);
                    let metadata = fs::symlink_metadata(&current)
                        .map_err(|_| format!("{code}_PATH_COMPONENT_MISSING"))?;
                    if metadata.file_type().is_symlink() || !metadata.is_dir() {
                        return Err(format!("{code}_UNSAFE_PATH_COMPONENT"));
                    }
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        let uid = metadata.uid();
                        if uid != 0 && uid != unsafe { libc::geteuid() } {
                            return Err(format!("{code}_PARENT_OWNER_INVALID"));
                        }
                        if metadata.mode() & 0o022 != 0
                            && !(uid == 0 && metadata.mode() & 0o1000 != 0)
                        {
                            return Err(format!("{code}_PARENT_WRITABLE_BY_GROUP_OR_OTHER"));
                        }
                        if uid != 0
                            && uid == unsafe { libc::geteuid() }
                            && metadata.mode() & 0o200 != 0
                        {
                            return Err(format!("{code}_SERVICE_CAN_REPLACE_PARENT_CONTENTS"));
                        }
                    }
                }
                Component::CurDir => {}
                Component::Prefix(prefix) => current.push(prefix.as_os_str()),
                Component::ParentDir => return Err(format!("{code}_NON_CANONICAL_PATH")),
            }
        }
        Ok(())
    }

    fn regular_file(
        path: &std::path::Path,
        code: &str,
        mode: u32,
        private: bool,
    ) -> Result<(), String> {
        validate_path_components(path, code)?;
        let metadata = fs::symlink_metadata(path).map_err(|_| format!("{code}_MISSING"))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!("{code}_NOT_REGULAR_FILE"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let uid = metadata.uid();
            if private {
                if uid != unsafe { libc::geteuid() } {
                    return Err(format!("{code}_OWNER_MISMATCH"));
                }
            } else if uid != 0 && uid != unsafe { libc::geteuid() } {
                return Err(format!("{code}_OWNER_MISMATCH"));
            }
            if metadata.mode() & 0o7777 != mode {
                return Err(format!("{code}_MODE_MUST_BE_{mode:04o}"));
            }
        }
        #[cfg(not(unix))]
        let _ = (mode, private);
        Ok(())
    }

    let tls = tls.ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_TLS".to_string())?;
    regular_file(&tls.cert_pem_path, "CUSTODY_GATEWAY_TLS_CERT", 0o440, false)?;
    regular_file(&tls.key_pem_path, "CUSTODY_GATEWAY_TLS_KEY", 0o400, true)?;
    let worker_ca = tls
        .client_ca_pem_path
        .as_ref()
        .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_WORKER_CLIENT_CA".to_string())?;
    regular_file(worker_ca, "CUSTODY_GATEWAY_TLS_CLIENT_CA", 0o440, false)?;
    let peer_ca =
        peer_ca_path.ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_SERVER_CA".to_string())?;
    regular_file(peer_ca, "CUSTODY_PEER_SERVER_CA", 0o440, false)?;
    let peer_identity = peer_client_identity_path
        .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_CLIENT_IDENTITY".to_string())?;
    regular_file(peer_identity, "CUSTODY_PEER_CLIENT_IDENTITY", 0o400, true)?;
    Ok(())
}

async fn real_main() -> Result<(), String> {
    // Fail closed before loading any production credentials or key material.
    harden_production_process()?;
    let args: Vec<String> = env::args().collect();
    let subcmd = args.get(1).map(String::as_str).unwrap_or("help");

    match subcmd {
        "peer" => {
            let party_index: u8 = env_required("CUSTODY_PEER_INDEX")?
                .parse()
                .map_err(|_| "INVALID_CUSTODY_PEER_INDEX".to_string())?;
            let listen_addr = env::var("CUSTODY_PEER_LISTEN")
                .unwrap_or_else(|_| format!("127.0.0.1:{}", 9100 + u16::from(party_index)));

            let peer_ed25519_signing_key_hex =
                load_secret_from_file_or_env("CUSTODY_PEER_ED25519_KEY")?;
            let peer_box_privkey_hex = load_secret_from_file_or_env("CUSTODY_PEER_BOX_PRIVKEY")?;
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
            let enforce_mtls =
                production_mode || env::var("CUSTODY_ENFORCE_MTLS").ok().as_deref() == Some("true");
            let tls = load_tls_from_env("CUSTODY_PEER")?;

            // Priority 5: In production_mode, raw env/file ShareKek fallback is forbidden until a real
            // hardware HSM / Cloud KMS provider is implemented. Fail closed inside cfg.validate().
            let key_protection_mode = if production_mode {
                if env::var("CUSTODY_SHARE_KEY_PROVIDER").ok().as_deref() == Some("pkcs11") {
                    ShareKeyProtectionMode::Pkcs11Hsm
                } else {
                    ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned
                }
            } else {
                ShareKeyProtectionMode::LocalTestFileOrEnv
            };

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
                key_protection_mode,
                enforce_mtls,
                production_mode,
            };
            cfg.validate()?;
            if production_mode {
                validate_peer_preflight_paths(&cfg)?;
            }

            let share_protection: Arc<dyn ShareProtectionProvider> = if production_mode {
                #[cfg(feature = "pkcs11-hsm")]
                {
                    wayones_custody_signer::share_store::pkcs11::validate_peer_token_binding(
                        cfg.party_index,
                        env::var("WAYONES_PKCS11_PEER_INDEX").ok().as_deref(),
                        env::var_os("WAYONES_PKCS11_USER_PIN").is_some(),
                    )?;
                    Arc::new(
                        wayones_custody_signer::share_store::pkcs11::Pkcs11ShareProtection::from_env(
                            &cfg.allowed_key_ids,
                        )?,
                    )
                }
                #[cfg(not(feature = "pkcs11-hsm"))]
                {
                    return Err("CUSTODY_PRODUCTION_PKCS11_FEATURE_REQUIRED".to_string());
                }
            } else {
                Arc::new(load_kek_for_test_env("CUSTODY_PEER")?)
            };

            if production_mode {
                share_protection.health_check()?;
            }
            if args.iter().any(|arg| arg == "--preflight") {
                if !production_mode {
                    return Err("CUSTODY_PEER_PREFLIGHT_REQUIRES_PRODUCTION".to_string());
                }
                println!(
                    "CUSTODY_PEER_PREFLIGHT_OK party_index={} production=true pkcs11=ok tls_files=ok private_paths=ok listener_started=false state_db_opened=false",
                    cfg.party_index
                );
                return Ok(());
            }

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let state = Arc::new(PeerDaemonState::new(&cfg, share_protection, db)?);
            let reaper_state = Arc::clone(&state);
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(10));
                loop {
                    ticker.tick().await;
                    let now_ms = chrono::Utc::now().timestamp_millis();
                    // Durable-store failures leave sessions resident; retry on the next tick.
                    let _ = reaper_state.reap_expired_signing_sessions(now_ms);
                }
            });
            let router = build_peer_router(state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "gateway" => {
            let listen_addr =
                env::var("CUSTODY_GATEWAY_LISTEN").unwrap_or_else(|_| "127.0.0.1:9000".to_string());
            let production_mode = env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
            let hmac_secret = if production_mode {
                load_secret_from_file_or_env("CUSTODY_SIGNER_HMAC_SECRET")?
            } else {
                SecretHexString {
                    value: env_required("CUSTODY_SIGNER_HMAC_SECRET")?,
                }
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
            let enforce_mtls =
                production_mode || env::var("CUSTODY_ENFORCE_MTLS").ok().as_deref() == Some("true");
            let allow_insecure =
                env::var("CUSTODY_ALLOW_INSECURE_LOOPBACK").ok().as_deref() == Some("true");
            let expected_client_sans: Vec<String> = env::var("CUSTODY_GATEWAY_CLIENT_SANS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let tls = load_tls_from_env("CUSTODY_GATEWAY")?;
            let peer_ca_cert_pem_path = env::var("CUSTODY_PEER_CA_CERT_PEM")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);
            let peer_client_identity_pem_path = env::var("CUSTODY_PEER_CLIENT_IDENTITY_PEM")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);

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
                peer_ca_cert_pem_path: peer_ca_cert_pem_path.clone(),
                peer_client_identity_pem_path: peer_client_identity_pem_path.clone(),
                expected_client_sans,
                allow_insecure_http_loopback: allow_insecure,
                enforce_mtls,
                production_mode,
            };
            cfg.validate()?;
            if production_mode {
                validate_gateway_preflight_paths(
                    cfg.tls.as_ref(),
                    cfg.peer_ca_cert_pem_path.as_ref(),
                    cfg.peer_client_identity_pem_path.as_ref(),
                )?;
                validate_private_state_db_path(&cfg.state_db_path, "CUSTODY_GATEWAY_STATE_DB")?;
            }
            if args.iter().any(|arg| arg == "--preflight") {
                if !production_mode {
                    return Err("CUSTODY_GATEWAY_PREFLIGHT_REQUIRES_PRODUCTION".to_string());
                }
                println!("CUSTODY_GATEWAY_PREFLIGHT_OK production=true tls_files=ok mtls_trust_files=ok listener_started=false state_db_opened=false");
                return Ok(());
            }

            let db = Arc::new(DurableState::open(&state_db_path)?);
            let transport = build_gateway_transport_from_env(
                &peers,
                &gateway_ed25519_signing_key_hex.value,
                peer_ca_cert_pem_path.as_ref(),
                peer_client_identity_pem_path.as_ref(),
            )?;
            let signing_plan_provider = if production_mode {
                Some(Arc::new(SupabaseSigningPlanProvider::from_env()?))
            } else {
                None
            };
            let gw_state = Arc::new(GatewayAppState {
                config: cfg,
                db,
                transport,
                signing_plan_provider,
            });
            let router = build_gateway_router(gw_state);
            serve_router(&listen_addr, router, tls.as_ref()).await
        }
        "cloudflare-dkg-share-import" => {
            if args.len() != 5 {
                return Err("USAGE: cloudflare-dkg-share-import <session_id> <key_id> <output_sealed_share_path>".to_string());
            }
            #[cfg(not(feature = "pkcs11-hsm"))]
            {
                Err(
                    "CUSTODY_PKCS11_FEATURE_REQUIRED: rebuild with --features pkcs11-hsm"
                        .to_string(),
                )
            }
            #[cfg(feature = "pkcs11-hsm")]
            {
                if !cfg!(target_os = "linux") {
                    return Err("CUSTODY_DKG_IMPORT_REQUIRES_LINUX_PRODUCTION_HOST".to_string());
                }
                if env::var("CUSTODY_ENV").ok().as_deref() != Some("production") {
                    return Err("CUSTODY_DKG_IMPORT_PRODUCTION_MODE_REQUIRED".to_string());
                }
                let session_id = &args[2];
                let key_id = &args[3];
                let output_path = PathBuf::from(&args[4]);
                let configured_share_dir = PathBuf::from(env_required("CUSTODY_PEER_SHARE_DIR")?);
                validate_import_output_path(&output_path, &configured_share_dir)?;
                let output_path_string = output_path
                    .to_str()
                    .ok_or_else(|| "CUSTODY_DKG_IMPORT_OUTPUT_PATH_INVALID_UTF8".to_string())?
                    .to_string();

                let party: u8 = env_required("CUSTODY_PEER_PARTY_INDEX")?
                    .parse()
                    .map_err(|_| "CUSTODY_PEER_PARTY_INDEX_INVALID".to_string())?;
                if !(1..=3).contains(&party) {
                    return Err("CUSTODY_PEER_PARTY_INDEX_INVALID".to_string());
                }
                let allowed_key_ids: Vec<String> = env_required("CUSTODY_ALLOWED_KEY_IDS")?
                    .split(',')
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
                    .collect();
                if !allowed_key_ids.iter().any(|allowed| allowed == key_id) {
                    return Err("CUSTODY_DKG_IMPORT_KEY_ID_NOT_ALLOWLISTED".to_string());
                }

                // Apply the same role binding and credential-source policy as daemon startup.
                // DKG import must never initialize a token for a different party or accept
                // a plaintext PIN from the process environment.
                wayones_custody_signer::share_store::pkcs11::validate_peer_token_binding(
                    party,
                    env::var("WAYONES_PKCS11_PEER_INDEX").ok().as_deref(),
                    env::var_os("WAYONES_PKCS11_USER_PIN").is_some(),
                )?;

                // Initialize and policy-check the HSM provider before reserving.
                // No unwrap or share write occurs until the durable reservation commits.
                let provider =
                    wayones_custody_signer::share_store::pkcs11::Pkcs11ShareProtection::from_env(
                        &allowed_key_ids,
                    )?;
                let worker_url =
                    reqwest::Url::parse(&env_required("CUSTODY_DKG_SHARE_WORKER_URL")?)
                        .map_err(|_| "CUSTODY_DKG_SHARE_WORKER_URL_INVALID".to_string())?;
                let signing_secret = load_secret_from_file_or_env("CUSTODY_PEER_ED25519_KEY")?;
                let seed_bytes = Zeroizing::new(
                    hex::decode(signing_secret.value.trim())
                        .map_err(|_| "CUSTODY_PEER_ED25519_KEY_INVALID_HEX".to_string())?,
                );
                let seed: Zeroizing<[u8; 32]> = Zeroizing::new(
                    seed_bytes
                        .as_slice()
                        .try_into()
                        .map_err(|_| "CUSTODY_PEER_ED25519_KEY_MUST_BE_32_BYTES".to_string())?,
                );
                let signing_key = ed25519_dalek::SigningKey::from_bytes(&seed);
                let client = wayones_custody_signer::transport::CloudflareDkgShareFetchClient::new(
                    party,
                    worker_url,
                    signing_key,
                )?;
                let (_envelope, envelope_bytes) =
                    client.fetch_envelope_with_bytes(session_id, key_id).await?;
                let envelope_sha256 = hex::encode(Sha256::digest(&envelope_bytes));
                let state = open_peer_import_state()?;
                // Read existing state first: a committed replay must verify its
                // existing file, while a brand-new receipt must not be created
                // when an unrelated destination already exists. Reservation is
                // still transactional, so concurrent first imports race safely.
                let receipt = match state.get_dkg_share_import_receipt(session_id, key_id, party)? {
                    Some(existing) => {
                        // reserve_dkg_share_import additionally verifies the immutable
                        // envelope/path binding and rejects RESERVED replays.
                        state.reserve_dkg_share_import(
                            session_id,
                            key_id,
                            party,
                            &envelope_sha256,
                            &output_path_string,
                            &chrono::Utc::now().to_rfc3339(),
                        )?;
                        existing
                    }
                    None => {
                        if import_output_exists(&output_path)? {
                            return Err(
                                "CUSTODY_DKG_IMPORT_OUTPUT_EXISTS_WITHOUT_RECEIPT".to_string()
                            );
                        }
                        state.reserve_dkg_share_import(
                            session_id,
                            key_id,
                            party,
                            &envelope_sha256,
                            &output_path_string,
                            &chrono::Utc::now().to_rfc3339(),
                        )?
                    }
                };
                match receipt {
                    DkgShareImportReceipt::Committed {
                        output_path: committed_path,
                        sealed_share_sha256,
                    } => {
                        if committed_path != output_path_string {
                            return Err("CUSTODY_DKG_IMPORT_RECEIPT_PATH_CONFLICT".to_string());
                        }
                        let actual = sha256_private_regular_file(&output_path)?;
                        if actual != sealed_share_sha256 {
                            return Err(
                                "CUSTODY_DKG_IMPORT_COMMITTED_FILE_DIGEST_MISMATCH".to_string()
                            );
                        }
                        println!(
                            "{}",
                            serde_json::to_string(&serde_json::json!({
                                "mode": "cloudflare-dkg-share-import",
                                "partyIndex": party,
                                "sessionId": session_id,
                                "keyId": key_id,
                                "sealedSharePath": output_path,
                                "sealedFileSha256": actual,
                                "receipt": "COMMITTED_REPLAY_VERIFIED",
                                "plaintextPersisted": false
                            }))
                            .unwrap_or_default()
                        );
                        Ok(())
                    }
                    DkgShareImportReceipt::Reserved => {
                        if import_output_exists(&output_path)? {
                            return Err(
                                "CUSTODY_DKG_IMPORT_RECOVERY_REQUIRED_OUTPUT_EXISTS".to_string()
                            );
                        }
                        let sealed = import_cloudflare_dkg_share_with_unwrapper(
                            &envelope_bytes,
                            session_id,
                            key_id,
                            party,
                            &provider,
                            &provider,
                            &output_path,
                        )?;
                        let sealed_digest = sha256_private_regular_file(&output_path)?;
                        state.commit_dkg_share_import(
                            session_id,
                            key_id,
                            party,
                            &envelope_sha256,
                            &output_path_string,
                            &sealed_digest,
                            &chrono::Utc::now().to_rfc3339(),
                        )?;
                        println!(
                            "{}",
                            serde_json::to_string(&serde_json::json!({
                                "mode": "cloudflare-dkg-share-import",
                                "partyIndex": party,
                                "sessionId": session_id,
                                "keyId": key_id,
                                "sealedSharePath": output_path,
                                "sealedCiphertextBytes": sealed.ciphertext_hex.len() / 2,
                                "sealedFileSha256": sealed_digest,
                                "receipt": "COMMITTED",
                                "plaintextPersisted": false,
                                "pkcs11Provider": "initialized-and-policy-checked"
                            }))
                            .unwrap_or_default()
                        );
                        Ok(())
                    }
                }
            }
        }
        "cloudflare-dkg-advance" => {
            if args.len() != 3 {
                return Err("USAGE: cloudflare-dkg-advance <existing_session_id>".to_string());
            }
            let session_id = &args[2];
            if !(32..=128).contains(&session_id.len())
                || !session_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return Err("CLOUDFLARE_DKG_SESSION_ID_INVALID".to_string());
            }
            let endpoint_map = parse_kv_map(&env_required("CUSTODY_CLOUDFLARE_WORKER_ENDPOINTS")?)?;
            let peer_key_values =
                parse_kv_map(&env_required("CUSTODY_CLOUDFLARE_PEER_PUBLIC_KEYS")?)?;
            if endpoint_map.len() != 3 || peer_key_values.len() != 3 {
                return Err("CLOUDFLARE_DKG_RELAY_REQUIRES_THREE_CONFIGURED_PEERS".to_string());
            }
            let mut peer_keys = BTreeMap::new();
            for (party, public_key) in peer_key_values {
                let party_index = party
                    .parse::<u8>()
                    .map_err(|_| "CLOUDFLARE_DKG_PEER_INDEX_INVALID".to_string())?;
                if !(1..=3).contains(&party_index)
                    || peer_keys.insert(party_index, public_key).is_some()
                {
                    return Err("CLOUDFLARE_DKG_PEER_INDEX_INVALID".to_string());
                }
            }
            let mut endpoints = Vec::with_capacity(3);
            for party in 1..=3u8 {
                let raw_url = endpoint_map
                    .get(&party.to_string())
                    .ok_or_else(|| format!("CLOUDFLARE_DKG_ENDPOINT_{party}_MISSING"))?;
                let base_url = reqwest::Url::parse(raw_url)
                    .map_err(|_| format!("CLOUDFLARE_DKG_ENDPOINT_{party}_INVALID"))?;
                endpoints.push(CloudflareWorkerEndpoint {
                    party_index: party,
                    base_url,
                });
            }
            let gateway_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let relay =
                CloudflareDkgRelayTransport::new(endpoints, &peer_keys, &gateway_key.value)?;
            let state_db_path = PathBuf::from(env_required("CUSTODY_GATEWAY_STATE_DB")?);
            let db = DurableState::open(&state_db_path)?;
            relay.relay_phase2_then_phase3(&db, session_id).await?;
            println!(
                "{}",
                serde_json::to_string(&serde_json::json!({
                    "mode": "cloudflare-dkg-advance",
                    "sessionId": session_id,
                    "phase2Delivery": "acknowledged",
                    "phase3Delivery": "acknowledged",
                    "parties": 3
                }))
                .unwrap_or_default()
            );
            Ok(())
        }
        "distributed-dkg" => {
            if args.len() < 4 {
                return Err("USAGE: distributed-dkg <key_id> <out_public_package_json>".to_string());
            }
            let key_id = &args[2];
            let pkg_out = PathBuf::from(&args[3]);
            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let (ca_bytes, client_bytes) = validate_ceremony_environment(&peers, &gw_key.value)?;
            let party_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport: Arc<dyn PeerTransport> = Arc::new(HttpPeerTransport::new(
                &peers,
                &gw_key.value,
                ca_bytes.as_deref(),
                client_bytes.as_deref(),
            )?);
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
                return Err(
                    "USAGE: distributed-refresh <key_id> <out_public_package_json>".to_string(),
                );
            }
            let key_id = &args[2];
            let pkg_out = PathBuf::from(&args[3]);
            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let (ca_bytes, client_bytes) = validate_ceremony_environment(&peers, &gw_key.value)?;
            let party_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport: Arc<dyn PeerTransport> = Arc::new(HttpPeerTransport::new(
                &peers,
                &gw_key.value,
                ca_bytes.as_deref(),
                client_bytes.as_deref(),
            )?);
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
            if args.len() < 6 {
                return Err("USAGE: distributed-repair <key_id> <target_idx> <helpers_csv> <public_package_json>".to_string());
            }
            let key_id = &args[2];
            let target: u8 = args[3].parse().map_err(|_| "INVALID_TARGET_IDX")?;
            let helpers: Vec<u8> = args[4]
                .split(',')
                .filter(|s| !s.trim().is_empty())
                .map(|s| {
                    s.trim()
                        .parse::<u8>()
                        .map_err(|_| "INVALID_HELPER_IDX".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?;
            let pkg_path = PathBuf::from(&args[5]);
            let existing_pkg = load_public_key_package(key_id, &pkg_path)?;

            let gw_key = load_secret_from_file_or_env("CUSTODY_GATEWAY_ED25519_KEY")?;
            let peers = parse_peer_endpoints(&env_required("CUSTODY_PEER_ENDPOINTS")?)?;
            let (ca_bytes, client_bytes) = validate_ceremony_environment(&peers, &gw_key.value)?;
            let all_indices: Vec<u8> = peers.iter().map(|p| p.party_index).collect();
            let transport: Arc<dyn PeerTransport> = Arc::new(HttpPeerTransport::new(
                &peers,
                &gw_key.value,
                ca_bytes.as_deref(),
                client_bytes.as_deref(),
            )?);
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
                return Err(
                    "USAGE: derive-address <key_id> <pkg_path> <chain_code_hex> <index>"
                        .to_string(),
                );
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
            println!("wayones-custody-signer commands: peer | gateway | cloudflare-dkg-share-import | cloudflare-dkg-advance | distributed-dkg | distributed-refresh | distributed-repair | derive-address");
            Ok(())
        }
    }
}

#[cfg(all(test, feature = "pkcs11-hsm"))]
mod dkg_import_file_guard_tests {
    use super::{import_output_exists, sha256_private_regular_file, validate_import_output_path};
    use sha2::{Digest, Sha256};
    use tempfile::tempdir;

    #[test]
    fn import_output_guard_restricts_destination_to_configured_private_share_directory() {
        let dir = tempdir().unwrap();
        let other = tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            std::fs::set_permissions(other.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let output = dir.path().join("share.sealed");
        assert!(validate_import_output_path(&output, dir.path()).is_ok());
        assert!(validate_import_output_path(&output, other.path()).is_err());
        assert!(validate_import_output_path(
            std::path::Path::new("relative/share.sealed"),
            dir.path()
        )
        .is_err());
    }

    #[test]
    fn sealed_file_digest_is_bounded_and_rejects_non_regular_files() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("share.sealed");
        let bytes = b"sealed-share-envelope";
        std::fs::write(&file, bytes).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert_eq!(
            sha256_private_regular_file(&file).unwrap(),
            hex::encode(Sha256::digest(bytes))
        );
        assert!(sha256_private_regular_file(dir.path()).is_err());
    }

    #[test]
    fn output_existence_check_handles_missing_and_present_paths() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("share.sealed");
        assert!(!import_output_exists(&file).unwrap());
        std::fs::write(&file, b"sealed").unwrap();
        assert!(import_output_exists(&file).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn sealed_file_digest_rejects_symlink_targets() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("share.sealed");
        let link = dir.path().join("share-link.sealed");
        std::fs::write(&file, b"sealed").unwrap();
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert!(sha256_private_regular_file(&link).is_err());
    }
}

#[cfg(test)]
mod production_secret_source_tests {
    use super::{read_secret_file, select_secret_source};
    use tempfile::TempDir;

    #[test]
    fn production_secret_source_requires_file_and_rejects_inline_hex() {
        assert_eq!(
            select_secret_source(
                "CUSTODY_PEER_ED25519_KEY",
                Some("/secure/peer.key".to_string()),
                false,
                true
            )
            .unwrap(),
            Some("/secure/peer.key".to_string())
        );
        assert!(select_secret_source("CUSTODY_PEER_ED25519_KEY", None, false, true).is_err());
        assert!(select_secret_source(
            "CUSTODY_PEER_ED25519_KEY",
            Some("/secure/peer.key".to_string()),
            true,
            true
        )
        .is_err());
        assert_eq!(
            select_secret_source("CUSTODY_PEER_ED25519_KEY", None, false, false).unwrap(),
            None
        );
    }

    #[test]
    fn secret_file_reader_bounds_and_rejects_empty_or_oversized_files() {
        let root = TempDir::new().unwrap();
        let path = root.path().join("peer-secret");
        std::fs::write(&path, b"  001122  ").unwrap();
        assert_eq!(
            &*read_secret_file(path.to_str().unwrap(), "TEST_SECRET", false).unwrap(),
            "001122"
        );
        std::fs::write(&path, b" ").unwrap();
        assert!(read_secret_file(path.to_str().unwrap(), "TEST_SECRET", false).is_err());
        std::fs::write(&path, vec![b'X'; 4097]).unwrap();
        assert!(read_secret_file(path.to_str().unwrap(), "TEST_SECRET", false).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn production_secret_file_requires_private_owner_and_rejects_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = TempDir::new().unwrap();
        let path = root.path().join("peer-secret");
        let link = root.path().join("peer-secret-link");
        std::fs::write(&path, b"001122").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            &*read_secret_file(path.to_str().unwrap(), "TEST_SECRET", true).unwrap(),
            "001122"
        );
        symlink(&path, &link).unwrap();
        assert!(read_secret_file(link.to_str().unwrap(), "TEST_SECRET", true).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        assert!(read_secret_file(path.to_str().unwrap(), "TEST_SECRET", true).is_err());
    }
}

#[cfg(test)]
mod peer_preflight_tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn write_file(path: &std::path::Path, private: bool) {
        fs::write(path, b"test-only-placeholder").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                path,
                fs::Permissions::from_mode(if private { 0o400 } else { 0o440 }),
            )
            .unwrap();
        }
        #[cfg(not(unix))]
        let _ = private;
    }

    fn safe_config(root: &std::path::Path) -> PeerDaemonConfig {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let share_dir = root.join("shares");
        fs::create_dir(&share_dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&share_dir, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let cert = root.join("peer-cert.pem");
        let key = root.join("peer-key.pem");
        let ca = root.join("client-ca.pem");
        write_file(&cert, false);
        write_file(&key, true);
        write_file(&ca, false);
        PeerDaemonConfig {
            party_index: 1,
            listen_addr: "127.0.0.1:9441".to_string(),
            peer_ed25519_signing_key_hex: SecretHexString {
                value: String::new(),
            },
            peer_box_privkey_hex: SecretHexString {
                value: String::new(),
            },
            trusted_gateway_ed25519_pubkey_hex: String::new(),
            expected_gateway_tls_san: Some("gateway.custody.internal".to_string()),
            peer_directory: BTreeMap::new(),
            trusted_attestor_pubkeys: BTreeMap::new(),
            revoked_attestation_ids: HashSet::new(),
            share_dir,
            allowed_key_ids: Vec::new(),
            state_db_path: root.join("peer-state.db"),
            tls: Some(TlsMaterialPaths {
                cert_pem_path: cert,
                key_pem_path: key,
                client_ca_pem_path: Some(ca),
            }),
            key_protection_mode: ShareKeyProtectionMode::Pkcs11Hsm,
            enforce_mtls: true,
            production_mode: true,
        }
    }

    #[test]
    fn peer_preflight_accepts_private_paths_and_tls_files() {
        let root = TempDir::new().unwrap();
        let cfg = safe_config(root.path());
        validate_peer_preflight_paths(&cfg).unwrap();
    }

    #[test]
    fn peer_preflight_rejects_relative_share_directory() {
        let root = TempDir::new().unwrap();
        let mut cfg = safe_config(root.path());
        cfg.share_dir = std::path::PathBuf::from("relative-shares");
        assert_eq!(
            validate_peer_preflight_paths(&cfg).unwrap_err(),
            "CUSTODY_PEER_SHARE_DIR_PATH_MUST_BE_ABSOLUTE"
        );
    }

    #[cfg(unix)]
    #[test]
    fn peer_preflight_rejects_group_writable_share_directory() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempDir::new().unwrap();
        let cfg = safe_config(root.path());
        fs::set_permissions(&cfg.share_dir, fs::Permissions::from_mode(0o770)).unwrap();
        assert_eq!(
            validate_peer_preflight_paths(&cfg).unwrap_err(),
            "CUSTODY_PEER_SHARE_DIR_NOT_PRIVATE"
        );
    }

    #[cfg(unix)]
    #[test]
    fn peer_preflight_requires_exact_tls_private_key_mode() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempDir::new().unwrap();
        let cfg = safe_config(root.path());
        let key = cfg.tls.as_ref().unwrap().key_pem_path.as_path();
        fs::set_permissions(key, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            validate_peer_preflight_paths(&cfg).unwrap_err(),
            "CUSTODY_PEER_TLS_KEY_MODE_MUST_BE_0400"
        );
    }

    #[test]
    fn peer_preflight_rejects_missing_tls_private_key() {
        let root = TempDir::new().unwrap();
        let cfg = safe_config(root.path());
        fs::remove_file(cfg.tls.as_ref().unwrap().key_pem_path.as_path()).unwrap();
        assert_eq!(
            validate_peer_preflight_paths(&cfg).unwrap_err(),
            "CUSTODY_PEER_TLS_KEY_MISSING"
        );
    }
}

#[cfg(test)]
mod gateway_preflight_tests {
    use super::{validate_gateway_preflight_paths, TlsMaterialPaths};
    use std::fs;
    use std::path::PathBuf;
    use tempfile::TempDir;

    #[cfg(unix)]
    fn safe_paths(root: &std::path::Path) -> (TlsMaterialPaths, PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let tls_dir = root.join("tls");
        fs::create_dir(&tls_dir).unwrap();
        fs::set_permissions(&tls_dir, fs::Permissions::from_mode(0o750)).unwrap();
        let cert = tls_dir.join("gateway-server-chain.pem");
        let key = root.join("gateway-server-key.pem");
        let worker_ca = tls_dir.join("worker-client-ca.pem");
        let peer_ca = tls_dir.join("peer-server-ca.pem");
        let identity = tls_dir.join("gateway-peer-client-identity.pem");
        for path in [&cert, &worker_ca, &peer_ca] {
            fs::write(path, b"public test fixture").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o440)).unwrap();
        }
        for path in [&key, &identity] {
            fs::write(path, b"private test fixture").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o400)).unwrap();
        }
        fs::set_permissions(&tls_dir, fs::Permissions::from_mode(0o550)).unwrap();
        fs::set_permissions(root, fs::Permissions::from_mode(0o500)).unwrap();
        (
            TlsMaterialPaths {
                cert_pem_path: cert,
                key_pem_path: key,
                client_ca_pem_path: Some(worker_ca),
            },
            peer_ca,
            identity,
        )
    }

    #[cfg(unix)]
    fn restore_dirs(root: &std::path::Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root.join("tls"), fs::Permissions::from_mode(0o750)).unwrap();
        fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[cfg(not(unix))]
    #[test]
    fn gateway_preflight_requires_worker_client_ca() {
        let root = TempDir::new().unwrap();
        let cert = root.path().join("gateway-server-chain.pem");
        let key = root.path().join("gateway-server-key.pem");
        fs::write(&cert, b"test cert").unwrap();
        fs::write(&key, b"test key").unwrap();
        let tls = TlsMaterialPaths {
            cert_pem_path: cert,
            key_pem_path: key,
            client_ca_pem_path: None,
        };
        assert_eq!(
            validate_gateway_preflight_paths(
                Some(&tls),
                Some(&root.path().join("peer-ca.pem")),
                Some(&root.path().join("peer-identity.pem"))
            )
            .unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_WORKER_CLIENT_CA"
        );
    }

    #[cfg(unix)]
    #[test]
    fn gateway_preflight_accepts_all_protected_tls_and_mtls_files() {
        let root = TempDir::new().unwrap();
        let (tls, peer_ca, identity) = safe_paths(root.path());
        let result = validate_gateway_preflight_paths(Some(&tls), Some(&peer_ca), Some(&identity));
        restore_dirs(root.path());
        result.unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn gateway_preflight_rejects_gateway_key_with_mode_0600() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempDir::new().unwrap();
        let (tls, peer_ca, identity) = safe_paths(root.path());
        fs::set_permissions(&tls.key_pem_path, fs::Permissions::from_mode(0o600)).unwrap();
        let result = validate_gateway_preflight_paths(Some(&tls), Some(&peer_ca), Some(&identity));
        restore_dirs(root.path());
        assert_eq!(
            result.unwrap_err(),
            "CUSTODY_GATEWAY_TLS_KEY_MODE_MUST_BE_0400"
        );
    }

    #[cfg(unix)]
    #[test]
    fn gateway_preflight_requires_distinct_peer_server_ca_and_client_identity() {
        let root = TempDir::new().unwrap();
        let (tls, _peer_ca, identity) = safe_paths(root.path());
        let result = validate_gateway_preflight_paths(Some(&tls), None, Some(&identity));
        restore_dirs(root.path());
        assert_eq!(
            result.unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_PEER_SERVER_CA"
        );
        let root2 = TempDir::new().unwrap();
        let (tls2, peer_ca2, _identity2) = safe_paths(root2.path());
        let result2 = validate_gateway_preflight_paths(Some(&tls2), Some(&peer_ca2), None);
        restore_dirs(root2.path());
        assert_eq!(
            result2.unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_PEER_CLIENT_IDENTITY"
        );
    }

    #[cfg(unix)]
    #[test]
    fn gateway_preflight_rejects_missing_worker_client_ca() {
        let root = TempDir::new().unwrap();
        let (mut tls, peer_ca, identity) = safe_paths(root.path());
        tls.client_ca_pem_path = None;
        let result = validate_gateway_preflight_paths(Some(&tls), Some(&peer_ca), Some(&identity));
        restore_dirs(root.path());
        assert_eq!(
            result.unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_WORKER_CLIENT_CA"
        );
    }
}
