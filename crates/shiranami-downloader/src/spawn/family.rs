//! Ending a child together with everything it started.
//!
//! The yt-dlp this app installs is a launcher that unpacks itself and starts
//! the real program. Killing only the launcher leaves that one downloading, and
//! on Windows holding its files open so nobody can delete them.

use tokio::process::{Child, Command};

pub(super) use imp::Family;

/// Set up `command` so that [`Family::of`] can find what it starts.
pub(super) fn prepare(command: &mut Command) {
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(not(unix))]
    let _ = command;
}

#[cfg(unix)]
mod imp {
    use rustix::process::{Pid, Signal, kill_process_group};

    use super::Child;

    /// A child and its descendants, killed when dropped.
    pub(in crate::spawn) struct Family(Option<Pid>);

    impl Family {
        /// The family of a child that was [`super::prepare`]d to lead a group.
        pub(in crate::spawn) fn of(child: &Child) -> Self {
            Self(
                child
                    .id()
                    .and_then(|id| i32::try_from(id).ok())
                    .and_then(Pid::from_raw),
            )
        }

        /// Let go of it: the child ended by itself, so its number may soon
        /// belong to someone else.
        pub(in crate::spawn) fn release(&mut self) {
            self.0 = None;
        }
    }

    impl Drop for Family {
        fn drop(&mut self) {
            if let Some(leader) = self.0 {
                // Fails when they are all gone already.
                let _ = kill_process_group(leader, Signal::KILL);
            }
        }
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod imp {
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_BASIC_LIMIT_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows::core::PCWSTR;

    use super::Child;

    /// A child and its descendants, killed when dropped, and by Windows itself
    /// when this app ends without dropping anything.
    pub(in crate::spawn) struct Family {
        _job: Option<OwnedHandle>,
    }

    impl Family {
        /// The family of a child that was just started.
        pub(in crate::spawn) fn of(child: &Child) -> Self {
            let job = job_around(child)
                .inspect_err(|error| tracing::warn!(%error, "could not make a job for a child"))
                .ok();
            Self { _job: job }
        }

        /// Nothing to let go of: a job names its members, not a number.
        #[allow(clippy::unused_self, reason = "the other platform needs it")]
        pub(in crate::spawn) fn release(&mut self) {}
    }

    /// A job holding `child`, whose members die when its handle is closed.
    fn job_around(child: &Child) -> windows::core::Result<OwnedHandle> {
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
                LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                ..JOBOBJECT_BASIC_LIMIT_INFORMATION::default()
            },
            ..JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default()
        };
        let size = u32::try_from(size_of_val(&limits)).unwrap_or_default();

        // SAFETY: `job` is a fresh handle that nothing else owns, `limits`
        // outlives the call that reads `size` bytes of it, and `child` keeps
        // its own handle open for as long as it is borrowed.
        unsafe {
            let job = OwnedHandle::from_raw_handle(CreateJobObjectW(None, PCWSTR::null())?.0);
            let handle = HANDLE(job.as_raw_handle());
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size,
            )?;
            if let Some(process) = child.raw_handle() {
                AssignProcessToJobObject(handle, HANDLE(process))?;
            }
            Ok(job)
        }
    }
}
