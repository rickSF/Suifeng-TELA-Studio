// Windows desktop only. Generic credentials are local to this user's logon.
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NOT_FOUND},
    Security::Credentials::*,
};
use zeroize::Zeroizing;
const ERR: &str = "无法访问 Windows 凭据管理器，未使用明文保存。";

pub struct Vault(Vec<u16>);
impl Vault {
    pub fn new(target: &str) -> Self {
        Self(target.encode_utf16().chain([0]).collect())
    }
    pub fn read(&self) -> Result<Option<Zeroizing<String>>, String> {
        let mut p = std::ptr::null_mut();
        // SAFETY: target is NUL terminated, and the OS-owned allocation is
        // copied before CredFree; no pointers to the allocation escape.
        unsafe {
            if CredReadW(self.0.as_ptr(), CRED_TYPE_GENERIC, 0, &mut p) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(ERR.into())
                };
            }
            if p.is_null() {
                return Err(ERR.into());
            }
            let result = if (*p).CredentialBlob.is_null()
                || !(1..=2048).contains(&(*p).CredentialBlobSize)
            {
                None
            } else {
                let bytes = std::slice::from_raw_parts(
                    (*p).CredentialBlob,
                    (*p).CredentialBlobSize as usize,
                );
                std::str::from_utf8(bytes)
                    .ok()
                    .map(|v| Zeroizing::new(v.to_owned()))
            };
            CredFree(p.cast());
            result.map(Some).ok_or_else(|| ERR.into())
        }
    }
    pub fn write(&self, value: &str) -> Result<(), String> {
        if !(1..=2048).contains(&value.len()) {
            return Err(ERR.into());
        }
        let mut bytes = Zeroizing::new(value.as_bytes().to_vec());
        // SAFETY: all pointed-to buffers live through the synchronous system call.
        unsafe {
            let mut cred: CREDENTIALW = std::mem::zeroed();
            cred.Type = CRED_TYPE_GENERIC;
            cred.TargetName = self.0.as_ptr().cast_mut();
            cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
            cred.CredentialBlobSize = bytes.len() as u32;
            cred.CredentialBlob = bytes.as_mut_ptr();
            if CredWriteW(&cred, 0) == 0 {
                return Err(ERR.into());
            }
        }
        Ok(())
    }
    pub fn clear(&self) -> Result<(), String> {
        // SAFETY: the target is NUL terminated and used only during this call.
        unsafe {
            if CredDeleteW(self.0.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
                && GetLastError() != ERROR_NOT_FOUND
            {
                return Err(ERR.into());
            }
        }
        Ok(())
    }
}
#[cfg(test)]
#[test]
fn disposable_vault_roundtrip() {
    let vault = Vault::new(&format!("Suifeng.Tela.Tests.{}", uuid::Uuid::new_v4()));
    assert!(vault.read().unwrap().is_none());
    vault.write("offline-fixture").unwrap();
    let value = vault.read().unwrap();
    vault.clear().unwrap();
    assert_eq!(value.unwrap().as_str(), "offline-fixture");
    assert!(vault.read().unwrap().is_none());
}
