use std::collections::BTreeMap;

use bitcoin::bip32::{ChainCode as BtcChainCode, ChildNumber, Fingerprint as BtcFingerprint, Xpub};
use dkls23_core::protocols::dkg_session::DkgSession;
use dkls23_core::protocols::repair::repair_assemble;
use dkls23_core::protocols::signing::SignData;
use dkls23_core::protocols::{Parameters, PartyIndex};
use dkls23_core::utilities::hashes::point_to_bytes;
use dkls23_secp256k1::{
    compute_btc_address, compute_eth_address, compute_tron_address, Party, PublicKeyPackage,
};
use k256::elliptic_curve::group::Curve;
use k256::{AffinePoint, ProjectivePoint, Secp256k1};
use rand::RngExt;
use ripemd::Ripemd160;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::policy::{verify_low_s_and_pubkey, SigningIntentContract};

pub const DKLS23_PINNED_VERSION: &str = "0.6.2";
pub const DKLS23_PINNED_COMMIT: &str = "beb6d3b066f870421e1707a22bd400b735e300d7";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedAddressBundle {
    pub index: u32,
    pub path: String,
    pub compressed_public_key_hex: String,
    pub eth_address: String,
    pub tron_address: String,
    pub btc_address: String,
}

/// Computes account-level BIP-32 `xpub` or `zpub` (depth=3, child 0x80000000) from the
/// DKG group public key + chain code so WAYONES' `hd-derivation.ts` (`deriveAllDepositAddressesFromXpubs`)
/// produces bit-for-bit identical deposit addresses at child path `m/0/<index>`!
pub fn export_account_extended_pubkey(
    pk: &AffinePoint,
    chain_code: &[u8; 32],
    as_zpub: bool,
) -> Result<String, String> {
    let comp = k256::PublicKey::from_affine(*pk)
        .map_err(|_| "DKLS23_PK_INVALID".to_string())?
        .to_sec1_bytes();
    let secp_pk = bitcoin::secp256k1::PublicKey::from_slice(&comp)
        .map_err(|e| format!("BIP32_PK_ENCODE_FAILED:{e}"))?;
    let xpub = Xpub {
        network: bitcoin::NetworkKind::Main,
        depth: 3,
        parent_fingerprint: BtcFingerprint::from([0u8; 4]),
        child_number: ChildNumber::from_hardened_idx(0).map_err(|e| e.to_string())?,
        chain_code: BtcChainCode::from(*chain_code),
        public_key: secp_pk,
    };
    if !as_zpub {
        return Ok(xpub.to_string());
    }
    let mut raw = xpub.encode();
    // Native SegWit P2WPKH zpub version bytes: 0x04b24746
    raw[0..4].copy_from_slice(&[0x04, 0xb2, 0x47, 0x46]);
    Ok(bitcoin::base58::encode_check(&raw))
}

pub fn derive_party_for_intent(
    party: &Party,
    intent: &SigningIntentContract,
) -> Result<Party, String> {
    if intent.operation_type == "SWEEP" {
        if let Some(idx) = intent
            .policy_context
            .as_ref()
            .and_then(|c| c.derivation_index)
        {
            let rel_path = format!("m/0/{idx}");
            return party
                .derive_from_path(&rel_path, |pk| compute_eth_address(pk))
                .map_err(|e| format!("CUSTODY_DERIVATION_FAILED:{}", e.description));
        }
    }
    Ok(party.clone())
}

pub fn derive_public_bundle(
    root_party: &Party,
    index: u32,
) -> Result<DerivedAddressBundle, String> {
    let rel_path = format!("m/0/{index}");
    let derived = root_party
        .derivation_data
        .derive_from_path(&rel_path)
        .map_err(|e| format!("DERIVE_CHILD_FAILED:{}", e.description))?;
    let comp_hex = hex::encode(point_to_bytes::<Secp256k1>(&derived.pk));
    Ok(DerivedAddressBundle {
        index,
        path: format!("m/0/{index}"),
        compressed_public_key_hex: comp_hex,
        eth_address: compute_eth_address(&derived.pk),
        tron_address: compute_tron_address(&derived.pk),
        btc_address: compute_btc_address(&derived.pk),
    })
}

pub fn derive_child_from_package(
    pkg: &PublicKeyPackage,
    index: u32,
    chain_code: &[u8; 32],
) -> Result<DerivedAddressBundle, String> {
    let root_data = dkls23_core::protocols::derivation::DerivData::<Secp256k1> {
        depth: 0,
        child_number: 0,
        parent_fingerprint: [0u8; 4],
        poly_point: k256::Scalar::ZERO,
        pk: *pkg.verifying_key(),
        chain_code: *chain_code,
    };
    let derived = root_data
        .derive_from_path(&format!("m/0/{index}"))
        .map_err(|e| format!("PACKAGE_DERIVE_FAILED:{}", e.description))?;
    let comp_hex = hex::encode(point_to_bytes::<Secp256k1>(&derived.pk));
    Ok(DerivedAddressBundle {
        index,
        path: format!("m/0/{index}"),
        compressed_public_key_hex: comp_hex,
        eth_address: compute_eth_address(&derived.pk),
        tron_address: compute_tron_address(&derived.pk),
        btc_address: compute_btc_address(&derived.pk),
    })
}

/// Runs threshold Distributed Key Generation across `share_count` parties (`threshold`-of-`share_count`)
/// using DKLs23 `DkgSession` with no trusted dealer.
pub fn run_dkg_ceremony(
    threshold: u8,
    share_count: u8,
) -> Result<(Vec<Party>, PublicKeyPackage), String> {
    let params = Parameters::new(threshold, share_count)
        .map_err(|e| format!("DKLS23_INVALID_PARAMS:{e}"))?;
    let mut session_id = [0u8; 32];
    rand::rng().fill(&mut session_id);

    let mut sessions: BTreeMap<u8, DkgSession<Secp256k1>> = BTreeMap::new();
    let mut fragments: BTreeMap<u8, Vec<k256::Scalar>> = BTreeMap::new();

    for i in 1..=share_count {
        let pi = PartyIndex::new(i).map_err(|e| e.to_string())?;
        let sess = DkgSession::new(params.clone(), pi, session_id.to_vec());
        let p1 = sess.phase1();
        sessions.insert(i, sess);
        fragments.insert(i, p1);
    }

    let mut p2_routed: BTreeMap<u8, Vec<k256::Scalar>> = BTreeMap::new();
    for j in 1..=share_count {
        let row: Vec<k256::Scalar> = (1..=share_count)
            .map(|i| fragments[&i][(j - 1) as usize])
            .collect();
        p2_routed.insert(j, row);
    }

    let mut proofs = Vec::new();
    let mut zero_2to4 = Vec::new();
    let mut bip_2to4 = BTreeMap::new();
    for i in 1..=share_count {
        let pi = PartyIndex::new(i).map_err(|e| e.to_string())?;
        let (proof, zt, bip) = sessions
            .get_mut(&i)
            .unwrap()
            .phase2(&p2_routed[&i])
            .map_err(|e| format!("DKG_PHASE2_ABORT:{e:?}"))?;
        proofs.push(proof);
        zero_2to4.extend(zt);
        bip_2to4.insert(pi, bip);
    }

    let mut zero_3to4 = Vec::new();
    let mut mul_3to4 = Vec::new();
    let mut bip_3to4 = BTreeMap::new();
    for i in 1..=share_count {
        let pi = PartyIndex::new(i).map_err(|e| e.to_string())?;
        let (zt, mt, bip) = sessions
            .get_mut(&i)
            .unwrap()
            .phase3()
            .map_err(|e| format!("DKG_PHASE3_ABORT:{e:?}"))?;
        zero_3to4.extend(zt);
        mul_3to4.extend(mt);
        bip_3to4.insert(pi, bip);
    }

    let mut parties = Vec::with_capacity(share_count as usize);
    let mut pkg_opt: Option<PublicKeyPackage> = None;

    for i in 1..=share_count {
        let pi = PartyIndex::new(i).map_err(|e| e.to_string())?;
        let z2: Vec<_> = zero_2to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();
        let z3: Vec<_> = zero_3to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();
        let mr: Vec<_> = mul_3to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();

        let sess = sessions.remove(&i).unwrap();
        let (party, pkg) = sess
            .phase4(
                &proofs,
                &z2,
                &z3,
                &mr,
                &bip_2to4,
                &bip_3to4,
                |pk| compute_eth_address(pk),
            )
            .map_err(|e| format!("DKG_PHASE4_ABORT:{e:?}"))?;
        parties.push(party);
        if pkg_opt.is_none() {
            pkg_opt = Some(pkg);
        }
    }

    let pkg = pkg_opt.ok_or_else(|| "DKG_NO_PUBLIC_PACKAGE".to_string())?;
    Ok((parties, pkg))
}

/// Builds the current non-secret `PublicKeyPackage` (verifying shares `s_i * G`) from parties.
/// Must be refreshed after `RefreshComplete` so future `repair_assemble` verifies against new shares.
pub fn build_public_key_package_from_parties(parties: &[Party]) -> Result<PublicKeyPackage, String> {
    if parties.is_empty() {
        return Err("PKG_PARTIES_EMPTY".to_string());
    }
    let pk = parties[0].pk;
    let params = parties[0].parameters.clone();
    let mut shares = BTreeMap::new();
    for p in parties {
        if p.pk != pk {
            return Err("PKG_PARTY_PK_MISMATCH".to_string());
        }
        let vs = (ProjectivePoint::GENERATOR * p.poly_point).to_affine();
        shares.insert(p.party_index, vs);
    }
    Ok(PublicKeyPackage::new(pk, shares, params))
}

/// Complete key share refresh across all `share_count` parties (`RefreshComplete`):
/// rotates `poly_point` polynomials, OT states, and `zero_share` seeds without altering group `pk` or chain code!
pub fn run_complete_share_refresh(parties: &[Party]) -> Result<(Vec<Party>, PublicKeyPackage), String> {
    if parties.is_empty() {
        return Err("REFRESH_PARTIES_EMPTY".to_string());
    }
    let n = parties.len();
    let mut refresh_sid = [0u8; 32];
    rand::rng().fill(&mut refresh_sid);

    let mut p1_frags: BTreeMap<u8, Vec<k256::Scalar>> = BTreeMap::new();
    for p in parties {
        p1_frags.insert(p.party_index.as_u8(), p.refresh_complete_phase1());
    }

    let mut corrections = BTreeMap::new();
    let mut proofs = Vec::with_capacity(n);
    let mut zero_kept_2to3 = BTreeMap::new();
    let mut zero_tx_2to4 = Vec::new();

    for p in parties {
        let idx = p.party_index.as_u8();
        let recv: Vec<k256::Scalar> = parties
            .iter()
            .map(|sender| p1_frags[&sender.party_index.as_u8()][(idx - 1) as usize])
            .collect();
        let (corr, proof, zkept, ztx) = p.refresh_complete_phase2(&refresh_sid, &recv);
        corrections.insert(idx, corr);
        proofs.push(proof);
        zero_kept_2to3.insert(idx, zkept);
        zero_tx_2to4.extend(ztx);
    }

    let mut zero_kept_3to4 = BTreeMap::new();
    let mut zero_tx_3to4 = Vec::new();
    let mut mul_kept_3to4 = BTreeMap::new();
    let mut mul_tx_3to4 = Vec::new();

    for p in parties {
        let idx = p.party_index.as_u8();
        let (zk, zt, mk, mt) = p.refresh_complete_phase3(&refresh_sid, &zero_kept_2to3[&idx]);
        zero_kept_3to4.insert(idx, zk);
        zero_tx_3to4.extend(zt);
        mul_kept_3to4.insert(idx, mk);
        mul_tx_3to4.extend(mt);
    }

    let mut refreshed = Vec::with_capacity(n);
    for p in parties {
        let idx = p.party_index.as_u8();
        let pi = p.party_index;
        let z2: Vec<_> = zero_tx_2to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();
        let z3: Vec<_> = zero_tx_3to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();
        let mr: Vec<_> = mul_tx_3to4
            .iter()
            .filter(|m| m.parties.receiver == pi)
            .cloned()
            .collect();

        let new_party = p
            .refresh_complete_phase4(
                &refresh_sid,
                &corrections[&idx],
                &proofs,
                &zero_kept_3to4[&idx],
                &z2,
                &z3,
                &mul_kept_3to4[&idx],
                &mr,
            )
            .map_err(|e| format!("REFRESH_PHASE4_ABORT:{e:?}"))?;
        refreshed.push(new_party);
    }

    let updated_pkg = build_public_key_package_from_parties(&refreshed)?;
    Ok((refreshed, updated_pkg))
}

/// Recovers a lost share (`target_party_index`) from `helpers` (>= threshold healthy peers)
/// using DKLs23 `repair_term` + `repair_assemble`, then runs `run_complete_share_refresh`
/// across all parties so the recovered participant immediately regains full signing capability!
pub fn run_lost_peer_repair_and_refresh(
    surviving_helpers: &[&Party],
    package: &PublicKeyPackage,
    target_party_index: u8,
) -> Result<(Vec<Party>, PublicKeyPackage), String> {
    let target = PartyIndex::new(target_party_index).map_err(|e| e.to_string())?;
    if surviving_helpers.len() < usize::from(package.threshold()) {
        return Err("REPAIR_INSUFFICIENT_HELPERS".to_string());
    }
    let helper_indices: Vec<PartyIndex> =
        surviving_helpers.iter().map(|p| p.party_index).collect();
    let mut repair_id = [0u8; 32];
    rand::rng().fill(&mut repair_id);

    let mut terms = Vec::with_capacity(surviving_helpers.len());
    for helper in surviving_helpers {
        let term = helper
            .repair_term(&helper_indices, target, &repair_id)
            .map_err(|e| format!("REPAIR_TERM_FAILED:{e:?}"))?;
        terms.push(term);
    }

    let hollow_target = repair_assemble(package, target, &terms, |pk| compute_eth_address(pk))
        .map_err(|e| format!("REPAIR_ASSEMBLE_FAILED:{e:?}"))?;

    let mut all_parties: Vec<Party> = surviving_helpers.iter().map(|&p| p.clone()).collect();
    all_parties.push(hollow_target);
    all_parties.sort_by_key(|p| p.party_index.as_u8());

    run_complete_share_refresh(&all_parties)
}

/// Direct local 2-of-3 quorum signing over unlocked `Party` references (for isolated Rust unit/bench harnesses).
pub fn sign_digest_with_party_quorum(
    quorum: &[&Party],
    msg_hash: [u8; 32],
    sign_id: &[u8],
) -> Result<([u8; 32], [u8; 32], u8), String> {
    if quorum.len() < 2 {
        return Err("SIGNING_QUORUM_BELOW_THRESHOLD".to_string());
    }
    let expected_pk = quorum[0].pk;
    let indices: Vec<PartyIndex> = quorum.iter().map(|p| p.party_index).collect();

    let mut data_map = BTreeMap::new();
    let mut u1 = BTreeMap::new();
    let mut k1 = BTreeMap::new();
    let mut tx1 = Vec::new();

    for &p in quorum {
        let counterparties: Vec<PartyIndex> = indices
            .iter()
            .copied()
            .filter(|&i| i != p.party_index)
            .collect();
        let data = SignData {
            sign_id: sign_id.to_vec(),
            counterparties,
            message_hash: msg_hash,
        };
        let (uk1, kp1, t1) = p
            .sign_phase1(&data)
            .map_err(|e| format!("SIGN_PHASE1_ABORT:{e:?}"))?;
        let idx = p.party_index.as_u8();
        data_map.insert(idx, data);
        u1.insert(idx, uk1);
        k1.insert(idx, kp1);
        tx1.extend(t1);
    }

    let mut u2 = BTreeMap::new();
    let mut k2 = BTreeMap::new();
    let mut tx2 = Vec::new();
    for &p in quorum {
        let idx = p.party_index.as_u8();
        let recv: Vec<_> = tx1
            .iter()
            .filter(|m| m.parties.receiver == p.party_index)
            .cloned()
            .collect();
        let (uk2, kp2, t2) = p
            .sign_phase2(
                &data_map[&idx],
                u1.remove(&idx).unwrap(),
                k1.remove(&idx).unwrap(),
                &recv,
            )
            .map_err(|e| format!("SIGN_PHASE2_ABORT:{e:?}"))?;
        u2.insert(idx, uk2);
        k2.insert(idx, kp2);
        tx2.extend(t2);
    }

    let mut x_coord_opt: Option<String> = None;
    let mut broadcasts = Vec::with_capacity(quorum.len());
    for &p in quorum {
        let idx = p.party_index.as_u8();
        let recv: Vec<_> = tx2
            .iter()
            .filter(|m| m.parties.receiver == p.party_index)
            .cloned()
            .collect();
        let (rx, bcast) = p
            .sign_phase3(
                &data_map[&idx],
                u2.remove(&idx).unwrap(),
                k2.remove(&idx).unwrap(),
                &recv,
            )
            .map_err(|e| format!("SIGN_PHASE3_ABORT:{e:?}"))?;
        if let Some(ref existing) = x_coord_opt {
            if existing != &rx {
                return Err("SIGN_R_COORD_MISMATCH".to_string());
            }
        } else {
            x_coord_opt = Some(rx);
        }
        broadcasts.push(bcast);
    }

    let rx_hex = x_coord_opt.ok_or_else(|| "SIGN_MISSING_R".to_string())?;
    let idx0 = quorum[0].party_index.as_u8();
    let (s_hex, rec_id) = quorum[0]
        .sign_phase4(&data_map[&idx0], &rx_hex, &broadcasts, true)
        .map_err(|e| format!("SIGN_PHASE4_ABORT:{e:?}"))?;

    let r_vec = hex::decode(&rx_hex).map_err(|_| "SIGN_R_HEX_INVALID")?;
    let s_vec = hex::decode(&s_hex).map_err(|_| "SIGN_S_HEX_INVALID")?;
    if r_vec.len() != 32 || s_vec.len() != 32 {
        return Err("SIGN_SCALAR_LEN_INVALID".to_string());
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&r_vec);
    s.copy_from_slice(&s_vec);

    verify_low_s_and_pubkey(&msg_hash, &r, &s, rec_id, &expected_pk)?;
    Ok((r, s, rec_id))
}

pub fn bip32_fingerprint_from_pk(pk: &AffinePoint) -> [u8; 4] {
    let bytes = point_to_bytes::<Secp256k1>(pk);
    let digest = Ripemd160::digest(Sha256::digest(&bytes));
    let mut fp = [0u8; 4];
    fp.copy_from_slice(&digest[..4]);
    fp
}
