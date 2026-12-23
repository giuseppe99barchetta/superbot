//! Files reached from an open folder, one name at a time, never through a link: what the Bots (the same
//! system user) put in place of a folder or a file can't send botd's reads, writes or deletes elsewhere.

use std::ffi::CString;
use std::fs::File;
use std::io::{Error, ErrorKind, Result};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::Path;

/// One name inside a folder: not empty, ".", "..", nor with a "/" or a NUL.
fn name(n: &str) -> Result<CString> {
    if n.is_empty() || n == "." || n == ".." || n.contains('/') {
        return Err(Error::from(ErrorKind::InvalidInput));
    }
    CString::new(n).map_err(|_| Error::from(ErrorKind::InvalidInput))
}

fn check(r: libc::c_int) -> Result<libc::c_int> {
    if r < 0 { Err(Error::last_os_error()) } else { Ok(r) }
}

/// A folder botd was configured with, opened as it is (it is trusted, as configured).
pub fn root(p: &Path) -> Result<OwnedFd> {
    Ok(File::open(p).and_then(|f| if f.metadata()?.is_dir() { Ok(f) } else { Err(Error::from(ErrorKind::NotADirectory)) })?.into())
}

/// The folder `n` in `dir`, not a link; made 0700 first with `create`.
pub fn dir(dir: &OwnedFd, n: &str, create: bool) -> Result<OwnedFd> {
    let c = name(n)?;
    if create {
        // SAFETY: a valid folder fd and a NUL-terminated name.
        let r = unsafe { libc::mkdirat(dir.as_raw_fd(), c.as_ptr(), 0o700) };
        if r < 0 && Error::last_os_error().kind() != ErrorKind::AlreadyExists {
            return Err(Error::last_os_error());
        }
    }
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: as above; the fd returned is ours alone.
    Ok(unsafe { OwnedFd::from_raw_fd(check(libc::openat(dir.as_raw_fd(), c.as_ptr(), flags))?) })
}

/// The folders `names` one inside the other from `start`.
pub fn walk(start: &Path, names: &[&str], create: bool) -> Result<OwnedFd> {
    names.iter().try_fold(root(start)?, |d, n| dir(&d, n, create))
}

/// The file `n` in `dir`, opened with `flags` (plus no link, close on exec) and, if made, mode 0600.
pub fn file(dir: &OwnedFd, n: &str, flags: libc::c_int) -> Result<File> {
    let c = name(n)?;
    // SAFETY: a valid folder fd and a NUL-terminated name; the fd returned is ours alone.
    Ok(unsafe { File::from_raw_fd(check(libc::openat(dir.as_raw_fd(), c.as_ptr(), flags | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o600))?) })
}

/// The names in an open folder.
pub fn names(dir: &OwnedFd) -> Vec<String> {
    // The fd's own entry: the open folder, whatever its path is now.
    std::fs::read_dir(format!("/proc/self/fd/{}", dir.as_raw_fd())).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).collect()
}

/// What `n` in `dir` is, without following it if it is a link.
pub fn stat(dir: &OwnedFd, n: &str) -> Result<libc::stat> {
    let c = name(n)?;
    // SAFETY: an all-zero stat is valid; fstatat fills it.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: a valid folder fd, a NUL-terminated name, and a stat to fill.
    check(unsafe { libc::fstatat(dir.as_raw_fd(), c.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) })?;
    Ok(st)
}

pub fn is_dir(st: &libc::stat) -> bool {
    st.st_mode & libc::S_IFMT == libc::S_IFDIR
}

/// Removes the entry `n` of `dir` (a folder only if empty, with `folder`). A link goes, never what it points to.
pub fn unlink(dir: &OwnedFd, n: &str, folder: bool) -> Result<()> {
    let c = name(n)?;
    // SAFETY: a valid folder fd and a NUL-terminated name.
    check(unsafe { libc::unlinkat(dir.as_raw_fd(), c.as_ptr(), if folder { libc::AT_REMOVEDIR } else { 0 }) }).map(|_| ())
}

/// Moves `from` of `dir` to `to` of `into`.
pub fn rename(dir: &OwnedFd, from: &str, into: &OwnedFd, to: &str) -> Result<()> {
    let (a, b) = (name(from)?, name(to)?);
    // SAFETY: valid folder fds and NUL-terminated names.
    check(unsafe { libc::renameat(dir.as_raw_fd(), a.as_ptr(), into.as_raw_fd(), b.as_ptr()) }).map(|_| ())
}

/// Removes the folder `n` of `dir` and all it holds. Every step from an open folder: links inside go as
/// links, and a folder swapped for a link meanwhile can't be opened, so it stays.
pub fn remove_tree(parent: &OwnedFd, n: &str) -> Result<()> {
    let d = dir(parent, n, false)?;
    for e in names(&d) {
        match stat(&d, &e) {
            Ok(st) if is_dir(&st) => remove_tree(&d, &e)?,
            Ok(_) => unlink(&d, &e, false)?,
            Err(_) => {}
        }
    }
    unlink(parent, n, true)
}
