//! Web Push building blocks: VAPID key on disk, ES256 JWT (RFC 8292) and
//! aes128gcm payload encryption (RFC 8291). Sending comes later.
// The API routes and the sender that call these are not wired yet.
#![allow(dead_code)]

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64ct::{Base64UrlUnpadded as B64, Encoding};
use hkdf::Hkdf;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use sha2::Sha256;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::sync::OnceLock;

static KEY: OnceLock<SecretKey> = OnceLock::new();

pub fn b64(b: &[u8]) -> String {
    B64::encode_string(b)
}

pub fn unb64(s: &str) -> Option<Vec<u8>> {
    B64::decode_vec(s).ok()
}

/// Loads `DATA_DIR/vapid.key`, creating it on first start. Never logs the key.
pub fn init(data_dir: &Path) -> std::io::Result<()> {
    let key = load_or_create(&data_dir.join("vapid.key"))?;
    let _ = KEY.set(key);
    Ok(())
}

/// The VAPID public key (uncompressed P-256 point, base64url): the only part that leaves the process.
pub fn public_key() -> Option<String> {
    KEY.get().map(public_b64)
}

fn public_b64(k: &SecretKey) -> String {
    b64(k.public_key().to_encoded_point(false).as_bytes())
}

fn new_secret() -> SecretKey {
    // A random 32-byte string is not a valid scalar with probability ~2^-32.
    loop {
        if let Ok(k) = SecretKey::from_slice(&crate::random_bytes(32)) {
            return k;
        }
    }
}

fn load_or_create(path: &Path) -> std::io::Result<SecretKey> {
    let bad = |m: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, format!("{}: {m}", path.display()));
    match std::fs::read_to_string(path) {
        Ok(s) => {
            let mode = std::fs::metadata(path)?.permissions().mode();
            if mode & 0o077 != 0 {
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
                eprintln!("vapid.key permissions fixed");
            }
            let raw = unb64(s.trim()).ok_or_else(|| bad("not base64url"))?;
            SecretKey::from_slice(&raw).map_err(|_| bad("not a P-256 private key"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let key = new_secret();
            // Write a 0600 temp file, then link it in: the key is never readable by others
            // and a crash never leaves a half-written vapid.key.
            let tmp = path.with_extension(format!("tmp-{}", crate::short_id()));
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
            let r = f.write_all(b64(&key.to_bytes()).as_bytes()).and_then(|_| f.sync_all())
                .and_then(|_| std::fs::hard_link(&tmp, path));
            let _ = std::fs::remove_file(&tmp);
            match r {
                Ok(()) => Ok(key),
                // Another process won the race: use its key.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => load_or_create(path),
                Err(e) => Err(e),
            }
        }
        Err(e) => Err(e),
    }
}

/// `Authorization` header value for a push to `aud` (the push service origin).
pub fn vapid_header(aud: &str, sub: &str, now: i64) -> Option<String> {
    let k = KEY.get()?;
    Some(format!("vapid t={}, k={}", jwt(k, aud, sub, now), public_b64(k)))
}

/// ES256 JWT valid for 12 hours.
fn jwt(key: &SecretKey, aud: &str, sub: &str, now: i64) -> String {
    let head = b64(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = b64(serde_json::json!({"aud": aud, "exp": now + 12 * 3600, "sub": sub}).to_string().as_bytes());
    let input = format!("{head}.{claims}");
    let sig: Signature = SigningKey::from(key).sign(input.as_bytes());
    format!("{input}.{}", b64(&sig.to_bytes()))
}

/// RFC 8291 aes128gcm body: one record, `rs` 4096, padding delimiter 0x02.
/// `eph` and `salt` are passed in so the RFC test vector can check it byte for byte.
fn encrypt(ua_pub: &PublicKey, auth: &[u8], plaintext: &[u8], eph: &SecretKey, salt: &[u8; 16]) -> Option<Vec<u8>> {
    // 4096 minus the 16-byte tag and the delimiter.
    if plaintext.len() > 4096 - 17 {
        return None;
    }
    let ua = ua_pub.to_encoded_point(false);
    let eph_pub = eph.public_key().to_encoded_point(false);
    let shared = p256::ecdh::diffie_hellman(eph.to_nonzero_scalar(), ua_pub.as_affine());

    let mut info = b"WebPush: info\0".to_vec();
    info.extend_from_slice(ua.as_bytes());
    info.extend_from_slice(eph_pub.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes()).expand(&info, &mut ikm).ok()?;

    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).ok()?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).ok()?;

    let mut padded = plaintext.to_vec();
    padded.push(2);
    let ct = Aes128Gcm::new_from_slice(&cek).ok()?.encrypt(Nonce::from_slice(&nonce), padded.as_slice()).ok()?;

    let mut out = salt.to_vec();
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(eph_pub.as_bytes().len() as u8);
    out.extend_from_slice(eph_pub.as_bytes());
    out.extend_from_slice(&ct);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{VerifyingKey, signature::Verifier};

    fn secret(s: &str) -> SecretKey {
        SecretKey::from_slice(&unb64(s).unwrap()).unwrap()
    }

    #[test]
    fn rfc8291_appendix_a() {
        let as_priv = secret("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
        assert_eq!(public_b64(&as_priv), "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let ua = PublicKey::from_sec1_bytes(&unb64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4").unwrap()).unwrap();
        let auth = unb64("BTBZMqHH6r4Tts7J_aSIgg").unwrap();
        let salt: [u8; 16] = unb64("DGv6ra1nlYgDCS1FRnbzlw").unwrap().try_into().unwrap();
        let body = encrypt(&ua, &auth, b"When I grow up, I want to be a watermelon", &as_priv, &salt).unwrap();
        assert_eq!(b64(&body), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
        // Too big for one record.
        assert!(encrypt(&ua, &auth, &[0; 4080], &as_priv, &salt).is_none());
        assert!(encrypt(&ua, &auth, &[0; 4079], &as_priv, &salt).is_some());
    }

    #[test]
    fn jwt_verifies_with_public_key() {
        let k = new_secret();
        let t = jwt(&k, "https://fcm.googleapis.com", "https://bots.example", 1_000);
        let parts: Vec<&str> = t.split('.').collect();
        assert_eq!(parts.len(), 3);
        let head: serde_json::Value = serde_json::from_slice(&unb64(parts[0]).unwrap()).unwrap();
        assert_eq!(head, serde_json::json!({"typ": "JWT", "alg": "ES256"}));
        let claims: serde_json::Value = serde_json::from_slice(&unb64(parts[1]).unwrap()).unwrap();
        assert_eq!(claims, serde_json::json!({"aud": "https://fcm.googleapis.com", "exp": 1_000 + 43_200, "sub": "https://bots.example"}));
        let pubk = VerifyingKey::from_sec1_bytes(&unb64(&public_b64(&k)).unwrap()).unwrap();
        let sig = Signature::from_slice(&unb64(parts[2]).unwrap()).unwrap();
        assert!(pubk.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).is_ok());
        // A different key must not verify it.
        let other = VerifyingKey::from(SigningKey::from(&new_secret()));
        assert!(other.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).is_err());
    }

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("push-test-{tag}-{}", crate::short_id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn key_file_is_private_and_reused() {
        let d = tmp_dir("key");
        let p = d.join("vapid.key");
        let a = load_or_create(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        let b = load_or_create(&p).unwrap();
        assert_eq!(a.to_bytes(), b.to_bytes());
        // Only vapid.key is left: no temp files.
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        // The public key never carries the private scalar.
        let private = std::fs::read_to_string(&p).unwrap();
        assert!(!public_b64(&a).contains(private.trim()));
        // Loose permissions are fixed, the key stays the same.
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let c = load_or_create(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(a.to_bytes(), c.to_bytes());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn bad_key_file_is_an_error_not_replaced() {
        let d = tmp_dir("bad");
        let p = d.join("vapid.key");
        std::fs::write(&p, "not a key!").unwrap();
        let e = load_or_create(&p).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::InvalidData);
        assert!(!e.to_string().contains("not a key"));
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "not a key!");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
