//! The production implementations of `crate::seam`'s three traits.
//!
//! `seam.rs` froze the method sets in Phase 14 and shipped only recording
//! doubles, because picking the concrete type behind each is a **boot**
//! decision:
//!
//! > Phase 16 picks the backend, the lock and the lifetime; the command layer
//! > only ever sees the traits below.
//!
//! This module is where those picks land. It is deliberately separate from
//! `boot::services`, which decides *whether* a service exists — here is *how* a
//! crate's API becomes the seam's.
//!
//! # Each adapter exists for a different reason
//!
//! - [`DiscordAdapter`] bridges an async trait onto a service whose two
//!   presence calls are **synchronous** — the crate queues into a state machine
//!   and a pump performs the effects, so `update` and `clear` return
//!   immediately. That is not laziness in the seam: the trait is `async` because
//!   `update_settings` genuinely is.
//! - [`MediaControlsAdapter`] wraps a `&mut`-only service in the lock its
//!   thread-affinity demands, which is the choice `seam.rs` says lives here.
//! - [`MediaFanOut`] is the seam value `media:playback-state` actually talks to.
//!   v1's handler updated the tray and the Windows taskbar bar from the same
//!   push as the OS media surface, and `commands/media.rs` promises the seam
//!   covers all three, so this is where one push becomes three renderings.
//! - [`PluginUpdater`] is the only one with no crate behind it at all
//!   (`crate::commands::updater`), so it is the largest, and it lives in its own
//!   module.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use shiranami_core::models::{
    DiscordMusicPresenceActivity, DiscordRpcSettings, DiscordRpcSettingsPatch,
};
use shiranami_core::notice::NoticeSink;
use shiranami_integrations::discord::{DiscordPresence, PresenceSocket};
use shiranami_media_controls::progress::{ProgressStatus, TaskbarProgress, TaskbarProgressBackend};
use shiranami_media_controls::{
    MediaControlsBackend, MediaControlsError, MediaControlsService, MediaState,
};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager as _, WebviewWindow};

use crate::seam::{MediaControls, Presence};

/// `crate::seam::Presence` over `shiranami_integrations::discord`.
///
/// Generic over the socket and the notice sink for the same reason the service
/// is: `SHIRANAMI_E2E=1` runs with neither, and the tests behind the crate run
/// with doubles for both.
pub struct DiscordAdapter<S: PresenceSocket, N: NoticeSink> {
    inner: Arc<DiscordPresence<S, N>>,
}

impl<S: PresenceSocket, N: NoticeSink> DiscordAdapter<S, N> {
    /// Adapt a presence service to the seam.
    pub fn new(inner: Arc<DiscordPresence<S, N>>) -> Self {
        Self { inner }
    }

    /// The service itself, for the pump the composition root drives.
    ///
    /// The seam deliberately has no `pump`: it is not one of the four v1
    /// channels the trait's method set was taken from, and a command has no
    /// business advancing a clock. Boot reaches the service through here.
    pub fn service(&self) -> &Arc<DiscordPresence<S, N>> {
        &self.inner
    }
}

#[async_trait]
impl<S: PresenceSocket + Send + Sync + 'static, N: NoticeSink + Send + Sync + 'static> Presence
    for DiscordAdapter<S, N>
{
    async fn update(&self, activity: Option<DiscordMusicPresenceActivity>) {
        // Synchronous on the crate side: it marks the presence dirty and the
        // pump sends it, which is what keeps a settings save from bypassing
        // Discord's fifteen-second rate limit.
        self.inner.update_presence(activity);
    }

    async fn clear(&self) {
        self.inner.clear_presence();
    }

    async fn update_settings(&self, patch: DiscordRpcSettingsPatch) -> DiscordRpcSettings {
        self.inner.update_settings(patch).await
    }
}

/// `crate::seam::MediaControls` over `shiranami_media_controls`.
///
/// # The lock is the decision `seam.rs` deferred here
///
/// `MediaControlsService::update` takes `&mut self`, and the seam hands out
/// `&self` behind an `Arc` — so something has to provide the interior
/// mutability. A `std::sync::Mutex` rather than `tokio`'s, and that is not the
/// usual "it guards plain data" argument:
///
/// - The guarded value is **not** `Send` on macOS or Windows.
///   `MediaControlsBackend` carries no `Send` bound precisely because
///   `SystemMediaTransportControls` belongs to the thread that owns the window
///   handle, so a `tokio::sync::Mutex` — whose guard is held across awaits and
///   may resume on a different worker — is the wrong tool by construction.
/// - Nothing is awaited while it is held. Every call inside is a synchronous OS
///   write, which is why `clippy::await_holding_lock` stays satisfied.
pub struct MediaControlsAdapter<B: MediaControlsBackend> {
    inner: Mutex<MediaControlsService<B>>,
}

impl<B: MediaControlsBackend> MediaControlsAdapter<B> {
    /// Adapt a media-controls service to the seam.
    pub fn new(inner: MediaControlsService<B>) -> Self {
        Self {
            inner: Mutex::new(inner),
        }
    }

    /// Push anything the update gate deferred.
    ///
    /// Boot drives this from a timer; `Applied::Deferred` is the gate saying
    /// "too soon, ask again", and without a caller the last state change before
    /// a pause would never reach the OS.
    pub fn flush_due(&self, now: std::time::Instant) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if let Err(error) = guard.flush_due(now) {
            tracing::warn!(%error, "the OS media surface refused a deferred update");
        }
    }
}

#[async_trait]
impl<B: MediaControlsBackend + Send + 'static> MediaControls for MediaControlsAdapter<B> {
    async fn publish(&self, state: MediaState) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        // Infallible from the command layer's point of view, matching v1: a
        // media surface that refuses an update is cosmetic, and failing the
        // renderer's call would make it a visible error on every track change.
        if let Err(error) = guard.update(std::time::Instant::now(), state) {
            tracing::warn!(%error, "the OS media surface refused an update");
        }
    }

    async fn clear(&self) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if let Err(error) = guard.detach() {
            tracing::warn!(%error, "the OS media surface refused to clear");
        }
    }
}

/// A shell surface drawn from the playback state: the tray and the taskbar bar.
///
/// Synchronous and infallible for the same reason as the seam: each is a
/// cheap, cosmetic native call, and a failure is logged where it happens.
pub trait StateSurface: Send + Sync {
    /// Draw this state.
    fn show(&self, state: &MediaState);
}

/// `crate::seam::MediaControls` over every surface that shows what is playing.
///
/// The OS media surface is optional inside it: souvlaki can refuse to open (a
/// missing window handle, a locked-down session), and a tray that stopped
/// showing the current track because SMTC did would be a coupling v1 never
/// had. So the fan-out exists whenever the shell has surfaces, and the OS one
/// is one member of it.
pub struct MediaFanOut {
    os: Option<Arc<dyn MediaControls>>,
    surfaces: Vec<Box<dyn StateSurface>>,
}

impl MediaFanOut {
    /// Fan one push out to the OS surface, when there is one, and `surfaces`.
    pub fn new(os: Option<Arc<dyn MediaControls>>, surfaces: Vec<Box<dyn StateSurface>>) -> Self {
        Self { os, surfaces }
    }
}

#[async_trait]
impl MediaControls for MediaFanOut {
    async fn publish(&self, state: MediaState) {
        for surface in &self.surfaces {
            surface.show(&state);
        }
        if let Some(os) = &self.os {
            os.publish(state).await;
        }
    }

    /// v1's `media:clear-state` took the tray back to its idle menu and removed
    /// the taskbar bar, which is exactly what drawing `Cleared` does.
    async fn clear(&self) {
        for surface in &self.surfaces {
            surface.show(&MediaState::Cleared);
        }
        if let Some(os) = &self.os {
            os.clear().await;
        }
    }
}

/// The tray's now-playing block.
///
/// Looks the tray up on every push rather than holding it, because the tray is
/// installed after boot builds this value and may not exist at all.
pub struct TraySurface {
    app: AppHandle,
}

impl TraySurface {
    /// Draw into whatever tray `app` manages.
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl StateSurface for TraySurface {
    fn show(&self, state: &MediaState) {
        if let Some(tray) = self.app.try_state::<crate::tray::Tray>() {
            tray.update(&self.app, state);
        }
    }
}

/// The taskbar bar, written only when it changes.
///
/// v1 wrote it on every push. The percentage moves about once every couple
/// of seconds on a typical track, so comparing first saves most of the native
/// calls for the price of one lock.
pub struct TaskbarSurface<B: TaskbarProgressBackend> {
    backend: B,
    last: Mutex<Option<TaskbarProgress>>,
}

impl<B: TaskbarProgressBackend> TaskbarSurface<B> {
    /// Draw through `backend`.
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            last: Mutex::new(None),
        }
    }
}

impl<B: TaskbarProgressBackend + Send + Sync> StateSurface for TaskbarSurface<B> {
    fn show(&self, state: &MediaState) {
        let next = TaskbarProgress::from_state(state);
        let mut last = self
            .last
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if *last == Some(next) {
            return;
        }

        match self.backend.set_progress(next) {
            Ok(()) => *last = Some(next),
            // Not recorded, so the next push tries again.
            Err(error) => tracing::warn!(%error, "could not update the taskbar progress"),
        }
    }
}

/// `Window::set_progress_bar` as the crate's backend.
///
/// Compiles everywhere but is constructed on Windows only (see
/// `crate::media::build`): on macOS the same call draws a bar on the dock icon,
/// which v1 never had.
pub struct WindowTaskbarProgress {
    window: WebviewWindow,
}

impl WindowTaskbarProgress {
    /// Draw on `window`'s taskbar button.
    pub fn new(window: WebviewWindow) -> Self {
        Self { window }
    }
}

impl TaskbarProgressBackend for WindowTaskbarProgress {
    fn set_progress(&self, progress: TaskbarProgress) -> shiranami_media_controls::Result<()> {
        self.window
            .set_progress_bar(progress_bar_state(progress))
            .map_err(|error| MediaControlsError::Backend(error.to_string()))
    }
}

/// The crate's bar as Tauri's. Electron's `setProgressBar(-1)` is Tauri's
/// `ProgressBarStatus::None`, and v1's `{ mode: 'paused' }` is `Paused`.
fn progress_bar_state(progress: TaskbarProgress) -> ProgressBarState {
    ProgressBarState {
        status: Some(match progress.status {
            ProgressStatus::None => ProgressBarStatus::None,
            ProgressStatus::Normal => ProgressBarStatus::Normal,
            ProgressStatus::Paused => ProgressBarStatus::Paused,
        }),
        progress: progress.percent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seam::fake::RecordingMediaControls;
    use shiranami_media_controls::NullBackend;

    /// The adapter satisfies the seam over the crate's own null backend, and
    /// neither call panics or blocks. Cheap, and it is the only place the two
    /// `async_trait` impls are exercised at all without an OS surface.
    #[tokio::test]
    async fn the_media_adapter_publishes_and_clears_over_a_null_backend() {
        let adapter = MediaControlsAdapter::new(MediaControlsService::new(NullBackend));

        adapter.publish(MediaState::default()).await;
        adapter.flush_due(std::time::Instant::now());
        adapter.clear().await;
    }

    /// The seam is object-safe with the production adapter behind it — the
    /// property every `Deferred` field depends on, and one a `&mut`-taking
    /// service would have broken without the lock above.
    #[test]
    fn the_media_adapter_is_usable_as_the_seam() {
        let adapter: Arc<dyn MediaControls> = Arc::new(MediaControlsAdapter::new(
            MediaControlsService::new(NullBackend),
        ));

        assert_eq!(Arc::strong_count(&adapter), 1);
    }

    fn track(is_playing: bool, current_time: f64) -> MediaState {
        MediaState::Loaded(shiranami_media_controls::NowPlaying {
            is_playing,
            title: "Sakura Nights".to_owned(),
            artist: "Yumemi".to_owned(),
            album: "Lofi".to_owned(),
            duration: 200.0,
            current_time,
            playback_rate: 1.0,
            album_art: None,
        })
    }

    /// Records every state a surface was asked to draw.
    #[derive(Default)]
    struct RecordingSurface {
        shown: Arc<Mutex<Vec<MediaState>>>,
    }

    impl StateSurface for RecordingSurface {
        fn show(&self, state: &MediaState) {
            self.shown.lock().expect("unpoisoned").push(state.clone());
        }
    }

    /// Records every bar written, and can refuse.
    #[derive(Default, Clone)]
    struct RecordingProgress {
        written: Arc<Mutex<Vec<TaskbarProgress>>>,
        refuse: Arc<std::sync::atomic::AtomicBool>,
    }

    impl TaskbarProgressBackend for RecordingProgress {
        fn set_progress(&self, progress: TaskbarProgress) -> shiranami_media_controls::Result<()> {
            if self.refuse.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(MediaControlsError::Backend("no taskbar".to_owned()));
            }
            self.written.lock().expect("unpoisoned").push(progress);
            Ok(())
        }
    }

    impl RecordingProgress {
        fn written(&self) -> Vec<TaskbarProgress> {
            self.written.lock().expect("unpoisoned").clone()
        }
    }

    /// The promise `commands/media.rs` makes: one push reaches the OS surface
    /// and every shell surface, and so does a clear.
    #[tokio::test]
    async fn one_push_reaches_the_os_surface_and_every_shell_surface() {
        let os = Arc::new(RecordingMediaControls::default());
        let shown = Arc::new(Mutex::new(Vec::new()));
        let fan_out = MediaFanOut::new(
            Some(Arc::clone(&os) as Arc<dyn MediaControls>),
            vec![Box::new(RecordingSurface {
                shown: Arc::clone(&shown),
            })],
        );

        fan_out.publish(track(true, 10.0)).await;
        fan_out.clear().await;

        assert_eq!(os.published(), [track(true, 10.0)]);
        assert_eq!(os.clear_count(), 1);
        assert_eq!(
            *shown.lock().expect("unpoisoned"),
            [track(true, 10.0), MediaState::Cleared],
            "a clear takes the tray back to idle and removes the bar"
        );
    }

    /// Souvlaki refusing to open must not take the tray down with it.
    #[tokio::test]
    async fn the_shell_surfaces_draw_without_an_os_surface() {
        let shown = Arc::new(Mutex::new(Vec::new()));
        let fan_out = MediaFanOut::new(
            None,
            vec![Box::new(RecordingSurface {
                shown: Arc::clone(&shown),
            })],
        );

        fan_out.publish(track(false, 5.0)).await;

        assert_eq!(*shown.lock().expect("unpoisoned"), [track(false, 5.0)]);
    }

    /// v1's three states, through the surface: a normal bar, a paused bar at
    /// the same fraction, and no bar.
    #[test]
    fn the_taskbar_follows_playing_paused_and_stopped() {
        let backend = RecordingProgress::default();
        let surface = TaskbarSurface::new(backend.clone());

        surface.show(&track(true, 100.0));
        surface.show(&track(false, 100.0));
        surface.show(&MediaState::Cleared);

        assert_eq!(
            backend.written(),
            [
                TaskbarProgress {
                    status: ProgressStatus::Normal,
                    percent: Some(50)
                },
                TaskbarProgress {
                    status: ProgressStatus::Paused,
                    percent: Some(50)
                },
                TaskbarProgress::CLEARED,
            ]
        );
    }

    /// A tick that does not move the percentage is not a native call.
    #[test]
    fn an_unchanged_bar_is_not_rewritten() {
        let backend = RecordingProgress::default();
        let surface = TaskbarSurface::new(backend.clone());

        surface.show(&track(true, 100.0));
        surface.show(&track(true, 100.4));
        surface.show(&track(true, 102.0));

        assert_eq!(
            backend.written().len(),
            2,
            "50% twice is one write, 51% is the second"
        );
    }

    /// A refused write is retried on the next push rather than remembered as
    /// done, or a bar that failed once would stay wrong until the percentage
    /// moved.
    #[test]
    fn a_refused_write_is_retried() {
        let backend = RecordingProgress::default();
        let surface = TaskbarSurface::new(backend.clone());

        backend
            .refuse
            .store(true, std::sync::atomic::Ordering::SeqCst);
        surface.show(&track(true, 100.0));
        backend
            .refuse
            .store(false, std::sync::atomic::Ordering::SeqCst);
        surface.show(&track(true, 100.0));

        assert_eq!(backend.written().len(), 1);
    }

    #[test]
    fn the_crate_bar_maps_onto_tauris() {
        let cases = [
            (TaskbarProgress::CLEARED, ProgressBarStatus::None, None),
            (
                TaskbarProgress {
                    status: ProgressStatus::Normal,
                    percent: Some(42),
                },
                ProgressBarStatus::Normal,
                Some(42),
            ),
            (
                TaskbarProgress {
                    status: ProgressStatus::Paused,
                    percent: Some(7),
                },
                ProgressBarStatus::Paused,
                Some(7),
            ),
        ];

        for (progress, status, percent) in cases {
            let state = progress_bar_state(progress);
            assert!(
                matches!(state.status, Some(ref actual) if std::mem::discriminant(actual) == std::mem::discriminant(&status)),
                "{progress:?}"
            );
            assert_eq!(state.progress, percent);
        }
    }
}
