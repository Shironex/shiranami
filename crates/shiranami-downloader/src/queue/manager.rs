//! The queue's driver: applies effects, owns the child processes.
//!
//! # The lock is never held across an await
//!
//! [`QueueState`] sits behind a `std::sync::Mutex`, not a `tokio` one. Every
//! transition is synchronous, so the lock is taken, the effects are collected,
//! and the lock is dropped *before* anything is awaited. That is what
//! `clippy::await_holding_lock` enforces workspace-wide (§2.3), and it is why
//! the state machine was made pure in the first place.
//!
//! # Persistence failures never take down a download
//!
//! v1's persistence swallowed every error, and this keeps the policy: a write
//! that fails is logged, and the in-memory queue carries on. The download the
//! user is watching keeps working; the cost of the failure is that it may not
//! survive the next restart. `shiranami-db`'s repository module records that
//! this is where the swallowing belongs.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use shiranami_core::models::{
    DownloadChapter, DownloadProgress, DownloadProgressStatus, DownloadQueueItem,
    DownloadQueueSnapshot, DownloadQueueStatus, EnqueueDownloadInput,
};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::DownloaderError;
use crate::download::{DownloadFailure, DownloadProgressSink, DownloadRequest, DownloadRunner};
use crate::queue::broadcast::{SnapshotSink, Throttle};
use crate::queue::persistence::QueuePersistence;
use crate::queue::state::{Effect, QueueState};
use shiranami_core::sync::lock_or_recover as lock;

/// Resolves the directory downloads are written to.
///
/// A trait because the answer depends on a setting and on creating the
/// directory, both of which belong to the composition root — and because v1's
/// resolution could *throw*, which is a case the queue has to survive.
pub trait DownloadDirectory: Send + Sync {
    /// The directory to write into, created if missing.
    ///
    /// # Errors
    ///
    /// Any failure to resolve or create it. v1 let this throw synchronously
    /// out of `start()`, which left the item wedged in `active` forever with
    /// its concurrency slot held; here it settles the item as `error`.
    fn resolve(&self) -> crate::Result<PathBuf>;

    /// Whether the user wants the parts that are not music left out.
    ///
    /// Read when a download starts, so the switch applies to queued items too.
    /// `true` allows contacting SponsorBlock; the default does not.
    fn cut_talk(&self) -> bool {
        false
    }
}

/// Told when a download settles as failed.
///
/// The automatic yt-dlp update listens here: a failure that looks like the site
/// changed triggers an immediate update check and, when a newer yt-dlp lands, a
/// retry. Called after the item is already `error`, so a retry from inside the
/// callback's follow-up work finds it retryable.
pub trait FailureObserver: Send + Sync {
    /// Item `id`, downloading `url`, failed with `error`.
    fn failed(&self, id: &str, url: &str, error: &DownloaderError);
}

/// The download queue.
pub struct DownloadQueue {
    state: Mutex<QueueState>,
    /// One token per running download, so `cancel` can reach its child.
    tokens: Mutex<HashMap<String, CancellationToken>>,
    persistence: Arc<dyn QueuePersistence>,
    runner: Arc<dyn DownloadRunner>,
    sink: Arc<dyn SnapshotSink>,
    directory: Arc<dyn DownloadDirectory>,
    throttle: Throttle,
    /// Woken whenever a download settles, for [`Self::wait_until_idle`].
    settled: Notify,
    /// Set once by the composition root, when automatic updates are wired.
    failures: Mutex<Option<Arc<dyn FailureObserver>>>,
    /// Set for good by [`Self::shut_down`].
    closing: AtomicBool,
}

impl DownloadQueue {
    /// Build a queue. Construction starts nothing — see
    /// [`Self::hydrate_and_resume`].
    ///
    /// v1 separated the two for a reason worth keeping: a constructor that
    /// spawns downloads cannot be called before the database is open, which
    /// makes the boot order load-bearing and undocumented (R18).
    pub fn new(
        persistence: Arc<dyn QueuePersistence>,
        runner: Arc<dyn DownloadRunner>,
        sink: Arc<dyn SnapshotSink>,
        directory: Arc<dyn DownloadDirectory>,
    ) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(QueueState::new()),
            tokens: Mutex::new(HashMap::new()),
            persistence,
            runner,
            sink,
            directory,
            throttle: Throttle::new(),
            settled: Notify::new(),
            failures: Mutex::new(None),
            closing: AtomicBool::new(false),
        })
    }

    /// Report every failed download to `observer`, replacing any earlier one.
    pub fn observe_failures(&self, observer: Arc<dyn FailureObserver>) {
        *lock(&self.failures) = Some(observer);
    }

    /// Stop starting queued downloads, for a binary swap. See
    /// [`QueueState::hold`].
    pub fn hold(&self) {
        lock(&self.state).hold();
    }

    /// Undo [`Self::hold`] and start what it kept waiting.
    pub async fn release(self: &Arc<Self>) {
        let effects = lock(&self.state).release();
        self.apply(effects).await;
    }

    /// [`Self::release`] from a synchronous context, such as a guard's `Drop`.
    ///
    /// The hold is lifted immediately; starting what it kept waiting needs the
    /// async runtime, and is spawned onto it when there is one. Without a
    /// runtime (only at process teardown) nothing is started, and the next
    /// queue change starts it.
    pub fn release_detached(self: &Arc<Self>) {
        let effects = lock(&self.state).release();
        if effects.is_empty() {
            return;
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let queue = Arc::clone(self);
            runtime.spawn(async move { queue.apply(effects).await });
        }
    }

    /// Whether nothing is downloading.
    pub fn is_idle(&self) -> bool {
        lock(&self.state).is_idle()
    }

    /// Wait until nothing is downloading, for at most `limit`.
    ///
    /// Returns whether the queue went idle. Only meaningful under
    /// [`Self::hold`]: without it, a queued item can start the moment another
    /// finishes and the queue may never be idle at all.
    pub async fn wait_until_idle(&self, limit: Duration) -> bool {
        self.wait_until(limit, || self.is_idle()).await
    }

    /// Stop every running download, because the app is closing.
    ///
    /// The process ends without running a destructor, so without this yt-dlp
    /// would go on alone and its half of a mix would stay in the temporary
    /// folder. The rows are not touched: the downloads start again next time.
    ///
    /// Returns whether all of them stopped within `limit`.
    pub async fn shut_down(&self, limit: Duration) -> bool {
        self.closing.store(true, Ordering::SeqCst);
        for token in lock(&self.tokens).values() {
            token.cancel();
        }
        self.wait_until(limit, || lock(&self.tokens).is_empty())
            .await
    }

    /// Wait for `condition`, looking again whenever a download settles.
    async fn wait_until(&self, limit: Duration, condition: impl Fn() -> bool) -> bool {
        tokio::time::timeout(limit, async {
            loop {
                // Registered before the check, so a download settling between
                // the check and the await still wakes this.
                let settled = self.settled.notified();
                tokio::pin!(settled);
                settled.as_mut().enable();

                if condition() {
                    return;
                }
                settled.await;
            }
        })
        .await
        .is_ok()
    }

    /// The queue as the renderer mirrors it.
    pub fn snapshot(&self) -> DownloadQueueSnapshot {
        lock(&self.state).snapshot()
    }

    /// Reload the persisted queue and resume downloading.
    ///
    /// Best effort: a failure to read persisted state is logged and the queue
    /// starts empty. v1 wrapped this in a `try` because the call sat inside IPC
    /// registration, where a throw would silently skip every handler registered
    /// after it.
    pub async fn hydrate_and_resume(self: &Arc<Self>) {
        let paused = self.persistence.is_paused().await;
        let items = match self.persistence.load().await {
            Ok(items) => items,
            Err(error) => {
                tracing::warn!(%error, "could not hydrate the persisted download queue");
                Vec::new()
            }
        };

        if !items.is_empty() {
            tracing::info!(
                count = items.len(),
                paused,
                "restored download queue items from disk"
            );
        }

        let items = self.without_deleted_songs(items).await;
        let effects = lock(&self.state).hydrate(items, paused);
        self.apply(effects).await;
    }

    /// Leave out the songs of finished splits whose files are gone, and the
    /// rows with none left.
    ///
    /// The user deleted them since. Importing one would add a track that cannot
    /// be played. When the whole downloads folder is gone, a disk is probably
    /// not plugged in, so the persisted row stays for another start.
    async fn without_deleted_songs(&self, items: Vec<DownloadQueueItem>) -> Vec<DownloadQueueItem> {
        let mut kept = Vec::with_capacity(items.len());
        let mut deleted = Vec::new();
        for mut item in items {
            let Some(songs) = item
                .chapters
                .take_if(|_| item.status == DownloadQueueStatus::Done)
            else {
                kept.push(item);
                continue;
            };
            let mut there = Vec::with_capacity(songs.len());
            let mut disk_is_there = false;
            for song in songs {
                let path = PathBuf::from(song.file_path.as_deref().unwrap_or_default());
                if is_there(&path).await {
                    there.push(song);
                } else if let Some(downloads) = path.parent().and_then(Path::parent) {
                    disk_is_there |= is_there(downloads).await;
                }
            }
            if !there.is_empty() {
                item.chapters = Some(there);
                kept.push(item);
            } else if disk_is_there {
                deleted.push(item.id);
            }
        }
        if !deleted.is_empty()
            && let Err(error) = self.persistence.remove_many(&deleted).await
        {
            tracing::warn!(%error, "could not forget splits whose songs were deleted");
        }
        kept
    }

    /// Add one download and start it if a slot is free.
    ///
    /// Returns the new item's id. The id is a v4 UUID minted here rather than
    /// by SQLite, as every v1 handler did — the renderer's `z.string().uuid()`
    /// guards depend on it. Asking for a split that is already waiting or
    /// running returns that one's id.
    pub async fn enqueue(self: &Arc<Self>, input: EnqueueDownloadInput) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let effects = {
            let mut state = lock(&self.state);
            if input.chapters.is_some()
                && let Some(running) = state.unfinished_split(&input.url)
            {
                return running.to_owned();
            }
            state.enqueue(input, id.clone(), now_ms())
        };
        self.apply(effects).await;
        id
    }

    /// Cancel one item.
    pub async fn cancel(self: &Arc<Self>, id: &str) {
        let effects = lock(&self.state).cancel(id, now_ms());
        self.apply(effects).await;
    }

    /// Cancel everything and empty the queue.
    pub async fn cancel_all(self: &Arc<Self>) {
        let effects = lock(&self.state).cancel_all();
        self.apply(effects).await;
    }

    /// Remove finished, failed and cancelled items — except batch ones.
    pub async fn clear_completed(self: &Arc<Self>) {
        let effects = lock(&self.state).clear_completed();
        self.apply(effects).await;
    }

    /// Stop promoting queued items.
    pub async fn pause(self: &Arc<Self>) {
        let effects = lock(&self.state).pause();
        self.apply(effects).await;
    }

    /// Resume promoting queued items.
    pub async fn resume(self: &Arc<Self>) {
        let effects = lock(&self.state).resume();
        self.apply(effects).await;
    }

    /// Drop the rows for items the renderer has imported.
    pub async fn mark_imported(self: &Arc<Self>, ids: &[String]) {
        let effects = lock(&self.state).mark_imported(ids);
        self.apply(effects).await;
    }

    /// Keep the rows of these splits, whose import left out that many songs.
    pub async fn mark_unimported(self: &Arc<Self>, left_out: &[(String, u32)]) {
        for (id, count) in left_out {
            let effects = lock(&self.state).mark_unimported(id, *count);
            self.apply(effects).await;
        }
    }

    /// Re-queue one failed item.
    pub async fn retry(self: &Arc<Self>, id: &str) {
        let effects = lock(&self.state).retry(id, now_ms());
        self.apply(effects).await;
    }

    /// Re-queue every failed item.
    pub async fn retry_all_failed(self: &Arc<Self>) {
        let effects = lock(&self.state).retry_all_failed(now_ms());
        self.apply(effects).await;
    }

    /// Perform a transition's effects, in order.
    async fn apply(self: &Arc<Self>, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Persist(item) => {
                    if let Err(error) = self.persistence.upsert(&item).await {
                        tracing::warn!(%error, "could not persist a download queue item");
                    }
                }
                Effect::Forget(id) => {
                    if let Err(error) = self.persistence.remove(&id).await {
                        tracing::warn!(%error, "could not remove a persisted download queue item");
                    }
                }
                Effect::ForgetMany(ids) => {
                    if let Err(error) = self.persistence.remove_many(&ids).await {
                        tracing::warn!(%error, "could not remove persisted download queue items");
                    }
                }
                Effect::Clear => {
                    if let Err(error) = self.persistence.clear().await {
                        tracing::warn!(%error, "could not clear the persisted download queue");
                    }
                }
                Effect::SetPaused(paused) => self.persistence.set_paused(paused).await,
                Effect::Start(id) => self.spawn_download(id),
                Effect::Abort(id) => {
                    if let Some(token) = lock(&self.tokens).get(&id) {
                        token.cancel();
                    }
                }
                Effect::Broadcast => self.flush(),
                Effect::BroadcastProgress => self.schedule_flush(),
            }
        }
    }

    /// Emit a snapshot now, cancelling any pending progress tick.
    fn flush(&self) {
        self.throttle.cancel();
        self.sink.emit(self.snapshot());
    }

    /// Emit a snapshot on the next throttle tick.
    fn schedule_flush(self: &Arc<Self>) {
        let queue = Arc::clone(self);
        self.throttle.schedule(move || {
            queue.sink.emit(queue.snapshot());
        });
    }

    /// Begin one item's download on its own task.
    ///
    /// `tokio::spawn` rather than `tauri::async_runtime::spawn` (§2.3) because
    /// this crate has no Tauri dependency and every path that reaches here is
    /// already `async` — that is, already inside the runtime, which is the
    /// condition the rule exists to guarantee. The composition root calls these
    /// methods from `async` commands.
    fn spawn_download(self: &Arc<Self>, id: String) {
        let queue = Arc::clone(self);
        tokio::spawn(async move {
            queue.run_download(id).await;
        });
    }

    /// Run one download to its terminal state.
    async fn run_download(self: &Arc<Self>, id: String) {
        let Some(item) = lock(&self.state).get(&id).cloned() else {
            return;
        };
        let url = item.url;

        let download_dir = match self.directory.resolve() {
            Ok(dir) => dir,
            Err(error) => {
                // v1's synchronous-throw path. Without this branch the item
                // stays `active` with a live token, holding a concurrency slot
                // that nothing will ever free.
                tracing::error!(id, url, %error, "download item failed before starting");
                let effects = lock(&self.state).finish_error(&id, error.to_string(), now_ms());
                self.apply(effects).await;
                self.settled.notify_waiters();
                return;
            }
        };

        lock(&self.state).stamp_started(&id, now_ms());

        let token = CancellationToken::new();
        lock(&self.tokens).insert(id.clone(), token.clone());
        if self.closing.load(Ordering::SeqCst) {
            token.cancel();
        }

        let request = DownloadRequest {
            url: url.clone(),
            download_dir,
            title: item.title,
            youtube_id: item.youtube_id,
            cut_talk: self.directory.cut_talk(),
        };
        let observer = QueueObserver {
            queue: Arc::clone(self),
            id: id.clone(),
        };

        let outcome = match &item.chapters {
            Some(chapters) => self
                .runner
                .download_chapters(&request, chapters, &observer, &token)
                .await
                .map(Written::Songs),
            None => self
                .runner
                .download(&request, &observer, &token)
                .await
                .map(Written::File),
        };

        lock(&self.tokens).remove(&id);
        if outcome.is_err() && self.closing.load(Ordering::SeqCst) {
            // Stopped by `shut_down`, not by the user: the row stays as it is.
            self.settled.notify_waiters();
            return;
        }

        let mut failure = None;
        let effects = {
            let mut state = lock(&self.state);
            match outcome {
                Ok(Written::File(path)) => {
                    state.finish_done(&id, path.to_string_lossy().into_owned(), now_ms())
                }
                Ok(Written::Songs(songs)) => state.finish_split(&id, songs, now_ms()),
                Err(DownloadFailure::Cancelled) => state.finish_cancelled(&id, now_ms()),
                Err(DownloadFailure::Failed(error)) => {
                    tracing::error!(id, url, %error, "download item failed");
                    let effects = state.finish_error(&id, error.to_string(), now_ms());
                    failure = Some(error);
                    effects
                }
            }
        };

        self.apply(effects).await;
        self.settled.notify_waiters();

        if let Some(error) = failure {
            let observer = lock(&self.failures).clone();
            if let Some(observer) = observer {
                observer.failed(&id, &url, &error);
            }
        }
    }
}

/// What a finished download left on disk.
enum Written {
    /// One file.
    File(PathBuf),
    /// The songs of a split, each with its path.
    Songs(Vec<DownloadChapter>),
}

/// Routes one download's progress into the queue's state.
///
/// Progress transitions produce only broadcast effects — never a persistence
/// write — so they are applied inline rather than through the async
/// [`DownloadQueue::apply`], which is what lets this stay a synchronous sink.
struct QueueObserver {
    queue: Arc<DownloadQueue>,
    id: String,
}

impl DownloadProgressSink for QueueObserver {
    fn progress(&self, event: DownloadProgress) {
        let effects = match event.status {
            DownloadProgressStatus::Downloading => {
                lock(&self.queue.state).on_progress(&self.id, event.progress)
            }
            DownloadProgressStatus::Converting => {
                lock(&self.queue.state).on_converting(&self.id, event.progress)
            }
            // `done` and `error` are settled by the runner's return value, not
            // by a progress event. v1 said the same in a comment; here the
            // types say it.
            DownloadProgressStatus::Done | DownloadProgressStatus::Error => Vec::new(),
        };

        for effect in effects {
            match effect {
                Effect::Broadcast => self.queue.flush(),
                Effect::BroadcastProgress => self.queue.schedule_flush(),
                // A progress transition produces nothing else, and a future one
                // that did would be a persistence write on a path that runs
                // several times a second.
                other => tracing::warn!(?other, "unexpected effect from a progress transition"),
            }
        }
    }
}

/// Whether something is at `path`. Not knowing counts as yes.
async fn is_there(path: &Path) -> bool {
    tokio::fs::try_exists(path).await.unwrap_or(true)
}

/// Now, in epoch milliseconds — the unit every timestamp on the wire uses.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}
