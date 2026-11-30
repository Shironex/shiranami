//! The Windows volume mixer's name and icon for Shiranami.
//!
//! Playback is an HTML `<audio>` element in the renderer, so the WASAPI audio
//! session belongs to a `msedgewebview2.exe` child process, and that process
//! never sets a session display name. The mixer (quick settings and Settings,
//! Sound, Volume mixer) therefore falls back to the process's own identity:
//! "Microsoft Edge WebView2" with the WebView2 icon. WebView2 has no API for
//! this (WebView2Feedback#2236, tauri#11113). `window.rs` fixes the sibling
//! symptom, the SMTC flyout carrying the same name; this fixes the mixer.
//!
//! # What it does
//!
//! Every few seconds, on one dedicated thread, it walks the active render
//! endpoints and their audio sessions, and for each session whose process is a
//! **descendant of this process** it sets the display name to "Shiranami" and
//! the icon to this executable's own. A session that already carries both is
//! left alone, so the steady state is a read-only pass.
//!
//! The descendant test is the safety property. Another WebView2 host (Teams,
//! Widgets) has the same `msedgewebview2.exe` image name, so matching by name
//! would rename someone else's session; the parent chain cannot.
//!
//! # Why a poll and not `IAudioSessionNotification`
//!
//! The notification route is the textbook one and the wrong trade here. It needs
//! a hand-written COM object (`#[implement]`, more `unsafe`), one registration
//! per endpoint, a re-registration when the default device changes
//! (`IMMNotificationClient`, a second COM object), the documented "call
//! `GetSessionEnumerator` once or no events fire" workaround, and a callback that
//! runs on an arbitrary COM thread where a slow call can stall the audio stack.
//! A poll gets the same three cases (first play creates the session, a session is
//! recreated, the default device moves) from one code path with no callbacks. A
//! pass over a handful of sessions is microseconds of COM reads, and the process
//! snapshot is only taken when some session actually needs checking, so a
//! three-second interval costs nothing measurable. The price is that a session
//! can show the old name for up to one interval after it appears, which is not
//! observable: the mixer is opened by hand, not at the instant playback starts.
//!
//! It enumerates every *active* render endpoint rather than only the default
//! one, because the descendant filter already makes that safe and it removes the
//! eConsole versus eMultimedia question along with the device-change race.
//!
//! # Failure
//!
//! Nothing here can panic or block boot: [`spawn`] only starts a thread, and
//! every COM failure is logged at debug (it is expected while no audio device
//! exists) and retried on the next tick. On other platforms [`spawn`] is a
//! no-op.

use std::collections::HashMap;
use std::time::Duration;

/// The name the mixer shows.
#[cfg_attr(not(windows), allow(dead_code))]
const DISPLAY_NAME: &str = "Shiranami";

/// How often sessions are re-checked.
#[cfg_attr(not(windows), allow(dead_code))]
const SCAN_INTERVAL: Duration = Duration::from_secs(3);

/// Start the background pass. Windows only; a no-op elsewhere.
///
/// A plain OS thread, not `tauri::async_runtime`: the work is blocking COM
/// calls that need a thread of their own with a COM apartment, and R16 only
/// bans the bare `tokio` form.
pub fn spawn() {
    #[cfg(windows)]
    {
        let spawned = std::thread::Builder::new()
            .name("audio-session-name".into())
            .spawn(imp::run);
        if let Err(error) = spawned {
            tracing::warn!(%error, "could not start the audio session renamer");
        }
    }
}

/// Whether `pid` is `root` or one of its descendants.
///
/// `parents` maps a process id to its parent's id. The walk is bounded by the
/// map's size, because a stale parent link can form a cycle that never reaches
/// `root` or a missing entry.
///
/// A parent id alone is not proof. Windows keeps a dead parent's id in the
/// child's record and reuses ids, so an unrelated process can name a parent id
/// that now belongs to us. An edge is therefore accepted only when the parent
/// was created no later than the child, which a reused id cannot satisfy. If
/// either creation time is unreadable the edge is refused (fail closed).
/// `created` is called only for processes on the walked chain, so the cost is
/// a few handle opens per unfamiliar session, not one per process.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_descendant(
    pid: u32,
    root: u32,
    parents: &HashMap<u32, u32>,
    created: &mut dyn FnMut(u32) -> Option<u64>,
) -> bool {
    let mut current = pid;
    for _ in 0..=parents.len() {
        if current == root {
            return true;
        }
        let Some(&parent) = parents.get(&current) else {
            return false;
        };
        if parent == current {
            return false;
        }
        match (created(parent), created(current)) {
            (Some(parent_time), Some(child_time)) if parent_time <= child_time => current = parent,
            _ => return false,
        }
    }
    false
}

/// The `SetIconPath` string for an executable: the path, a comma, the icon index.
#[cfg_attr(not(windows), allow(dead_code))]
fn icon_spec(exe: &str) -> String {
    format!("{exe},0")
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod imp {
    use std::collections::HashMap;

    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::{
        DEVICE_STATE_ACTIVE, IAudioSessionControl, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, eRender,
    };
    use windows::Win32::System::Com::{
        CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
        CoUninitialize,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::core::{HSTRING, Interface as _, PWSTR};

    use super::{DISPLAY_NAME, SCAN_INTERVAL, icon_spec, is_descendant};

    /// The thread body: one MTA apartment, then scan forever.
    pub(super) fn run() {
        // SAFETY: balanced with `CoUninitialize` below, on this same thread.
        if let Err(error) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
            tracing::warn!(%error, "audio session renamer: COM init failed");
            return;
        }

        let Ok(exe) = std::env::current_exe() else {
            tracing::warn!("audio session renamer: no executable path");
            // SAFETY: matches the successful init above.
            unsafe { CoUninitialize() };
            return;
        };
        let icon = icon_spec(&exe.to_string_lossy());
        let root = std::process::id();

        loop {
            if let Err(error) = scan(root, &icon) {
                tracing::debug!(%error, "audio session pass failed");
            }
            std::thread::sleep(SCAN_INTERVAL);
        }
    }

    /// One pass over every active render endpoint.
    fn scan(root: u32, icon: &str) -> windows::core::Result<()> {
        // SAFETY: plain COM activation and reads; every interface is a
        // reference-counted wrapper dropped before the thread's COM teardown.
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;

            // Taken at most once per pass, and only when a session needs it.
            let mut parents: Option<HashMap<u32, u32>> = None;
            // Creation times looked up so far this pass, `None` when unreadable.
            let mut times: HashMap<u32, Option<u64>> = HashMap::new();

            for index in 0..devices.GetCount()? {
                let Ok(device) = devices.Item(index) else {
                    continue;
                };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                    continue;
                };
                let sessions = manager.GetSessionEnumerator()?;
                for slot in 0..sessions.GetCount()? {
                    let Ok(control) = sessions.GetSession(slot) else {
                        continue;
                    };
                    let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                        continue;
                    };
                    let pid = control2.GetProcessId().unwrap_or(0);
                    // 0 is the system sounds session.
                    if pid == 0 {
                        continue;
                    }
                    if pid != root {
                        let map = parents.get_or_insert_with(process_parents);
                        if !is_descendant(pid, root, map, &mut |id| {
                            *times.entry(id).or_insert_with(|| creation_time(id))
                        }) {
                            continue;
                        }
                    }
                    if let Err(error) = brand(&control, icon) {
                        tracing::debug!(%error, pid, "could not name an audio session");
                    }
                }
            }
        }
        Ok(())
    }

    /// Set the name and icon unless the session already has them.
    ///
    /// # Safety
    ///
    /// Caller must be on a COM-initialised thread; `control` is a live session.
    unsafe fn brand(control: &IAudioSessionControl, icon: &str) -> windows::core::Result<()> {
        // SAFETY: the contract above; the event-context GUID is optional.
        unsafe {
            if read(control.GetDisplayName()) != DISPLAY_NAME {
                control.SetDisplayName(&HSTRING::from(DISPLAY_NAME), std::ptr::null())?;
            }
            if read(control.GetIconPath()) != icon {
                control.SetIconPath(&HSTRING::from(icon), std::ptr::null())?;
            }
        }
        Ok(())
    }

    /// A COM-allocated string result as an owned `String`, freeing the original.
    fn read(result: windows::core::Result<PWSTR>) -> String {
        let Ok(text) = result else {
            return String::new();
        };
        // SAFETY: the audio API returns a NUL-terminated `CoTaskMemAlloc` string
        // that the caller owns; it is read once and freed once.
        unsafe {
            let owned = text.to_string().unwrap_or_default();
            CoTaskMemFree(Some(text.0.cast_const().cast()));
            owned
        }
    }

    /// A process's creation time as a `FILETIME` tick count, or `None` when it
    /// cannot be read (exited, or access denied).
    fn creation_time(pid: u32) -> Option<u64> {
        // SAFETY: the handle is closed on every path after a successful open;
        // the four `FILETIME` out-parameters are plain stack values.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let (mut created, mut exited, mut kernel, mut user) = Default::default();
            let read = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
            let _ = CloseHandle(handle);
            read.ok()?;
            Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
        }
    }

    /// Every running process's id mapped to its parent's.
    fn process_parents() -> HashMap<u32, u32> {
        let mut parents = HashMap::new();
        // SAFETY: the snapshot handle is closed on every path out; `entry` is
        // sized as the API requires before the first call.
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return parents;
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
        }
        parents
    }
}

#[cfg(test)]
mod tests {
    use super::{icon_spec, is_descendant};
    use std::collections::HashMap;

    /// 10 (app) > 20 (webview2 browser) > 30 (audio / renderer), and an
    /// unrelated 40 > 50 (another WebView2 host's tree).
    fn tree() -> HashMap<u32, u32> {
        HashMap::from([(10, 1), (20, 10), (30, 20), (40, 1), (50, 40)])
    }

    /// Creation times that increase down every chain: parents are older.
    fn times() -> HashMap<u32, u64> {
        HashMap::from([
            (1, 1),
            (10, 100),
            (20, 200),
            (30, 300),
            (40, 150),
            (50, 250),
        ])
    }

    fn check(pid: u32, root: u32, parents: &HashMap<u32, u32>, times: &HashMap<u32, u64>) -> bool {
        is_descendant(pid, root, parents, &mut |id| times.get(&id).copied())
    }

    #[test]
    fn the_root_and_its_descendants_match() {
        let (parents, times) = (tree(), times());
        assert!(check(10, 10, &parents, &times));
        assert!(check(20, 10, &parents, &times));
        assert!(check(30, 10, &parents, &times));
    }

    #[test]
    fn another_apps_tree_does_not_match() {
        let (parents, times) = (tree(), times());
        assert!(!check(40, 10, &parents, &times));
        assert!(!check(50, 10, &parents, &times));
    }

    #[test]
    fn an_unknown_pid_does_not_match() {
        assert!(!check(999, 10, &tree(), &times()));
    }

    #[test]
    fn a_reused_parent_pid_does_not_match() {
        // 60 was created at 50 and named parent 10, but 10 was created at 100:
        // the id was reused after 60's real parent died.
        let mut parents = tree();
        parents.insert(60, 10);
        let mut times = times();
        times.insert(60, 50);
        assert!(!check(60, 10, &parents, &times));
    }

    #[test]
    fn a_reused_pid_in_the_middle_of_a_chain_does_not_match() {
        // 70 > 30 is a stale edge: 30 is a live descendant now, but 70 predates it.
        let mut parents = tree();
        parents.insert(70, 30);
        let mut times = times();
        times.insert(70, 120);
        assert!(!check(70, 10, &parents, &times));
    }

    #[test]
    fn a_missing_creation_time_fails_closed() {
        let parents = tree();
        let mut times = times();
        times.remove(&30);
        assert!(!check(30, 10, &parents, &times));
        let mut times = self::times();
        times.remove(&10);
        assert!(!check(20, 10, &parents, &times));
    }

    #[test]
    fn a_parent_cycle_terminates() {
        let parents = HashMap::from([(5, 6), (6, 5), (7, 7)]);
        let times = HashMap::from([(5, 1), (6, 1), (7, 1)]);
        assert!(!check(5, 10, &parents, &times));
        assert!(!check(7, 10, &parents, &times));
    }

    #[test]
    fn the_icon_spec_is_path_comma_index() {
        assert_eq!(icon_spec(r"C:\a\Shiranami.exe"), r"C:\a\Shiranami.exe,0");
    }
}
