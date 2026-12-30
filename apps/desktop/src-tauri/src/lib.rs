//! Composition root for the Shiranami desktop shell.
//!
//! This crate is wiring only: it registers plugins, builds managed state and
//! exposes the command surface. All behaviour lives in the `shiranami-*`
//! crates, which is why every one of them is a dependency here and none of
//! them depends on this crate.
//!
//! Boot order is load-bearing (`docs/v2/architecture.md` §2.8) and lives in
//! [`boot::sequence`]. [`run`] below is the plugin registration and the event
//! wiring around it — everything with an *order* to it is one function call
//! away, so this file cannot become a second, competing definition of the
//! sequence.

pub mod adapters;
pub mod arch_guards;
pub mod audio_session;
pub mod bindings;
pub mod boot;
pub mod commands;
pub mod compact;
pub mod deep_link;
pub mod discover;
pub mod downloads;
pub mod error;
pub mod events;
pub mod folders;
pub mod infra;
pub mod media;
pub mod paths;
pub mod phone_sync;
pub mod seam;
pub mod shortcuts;
pub mod state;
pub mod system;
pub mod track_identity;
pub mod tray;
pub mod updater;
pub mod watch;
pub mod window;
pub mod wire;

use tauri::Manager as _;

/// Builds and runs the desktop shell. Blocks until the app exits.
///
/// # Registration order is a §2.8 obligation, not a style choice
///
/// `tauri-plugin-single-instance` is **first**, twice over: the plugin
/// documents the requirement, and two processes racing `shiranami.db` and the
/// settings file is a data-loss bug. Everything else follows step 4's list.
///
/// The Sentry plugin is registered *conditionally*, from a decision
/// [`boot::sequence::preflight`] already made before this function ran — §2.8
/// step 3 requires skipping it entirely when consent is absent, because the
/// plugin injects a browser-side SDK into the webview and a no-op DSN is not
/// enough.
pub fn run() {
    // Everything that must precede the builder: PATH hydration, logging,
    // settings, and the consent read that decides the next line.
    let mut preflight = boot::sequence::preflight();
    // The live client, if consent produced one. Taken as a value rather than a
    // boolean because the plugin needs the client itself.
    let sentry_enabled = sentry::Hub::current()
        .client()
        .filter(|_| preflight.sentry.is_some());
    let e2e = preflight.e2e;

    // One builder, shared: `invoke_handler` and `mount_events` must come from
    // the same instance the bindings were exported from, or the renderer calls
    // names the handler does not answer to.
    let specta = bindings::builder();

    // Close and minimize to tray. Managed on the builder rather than in
    // `setup` so it exists before the first window event and the first tray
    // click; the settings it reads are already loaded by preflight.
    let system = system::SystemState::new(system::SystemPrefs::watch(&preflight.settings));

    // The webview's pre-page script: `__SHIRANAMI_E2E__`, the mediaSession
    // suppression (D10), and §3.5's `localStorage` seed when a v1 dump was
    // migrated.
    //
    // It is delivered as a **plugin** because `tauri.conf.json` declares the
    // main window, so Tauri builds it during `build()` and there is no
    // `WebviewWindowBuilder` here to hang an `initialization_script` on.
    // `plugin::Builder::js_init_script` injects into every webview with the
    // same before-any-page-script timing, which is the property
    // `bridge/environment.ts` depends on — it reads both globals synchronously
    // at module scope, long before an `invoke` could answer.
    //
    // Phase 16 wrote `window::initialization_script` and never called it, so
    // until now neither global reached the webview and the renderer's
    // mediaSession was still live.
    let mut init_script = window::initialization_script(e2e);
    if let Some(seed) = preflight.renderer_seed.take() {
        init_script.push('\n');
        init_script.push_str(&seed);
    }

    let mut builder = tauri::Builder::default()
        // First, and for two independent reasons. See the doc above.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second launch may carry a `shiranami://` link in its argv, which
            // is how Windows and Linux deliver one to a running app.
            deep_link::on_second_instance(app, &args);
        }))
        .plugin(
            // The `C` parameter is the plugin's `tauri.conf.json` config
            // section. `()` says "this plugin has none" — which matters: a
            // plugin with an inferred config type would fail the builder the
            // way `tauri-plugin-updater` did when its section was absent.
            tauri::plugin::Builder::<tauri::Wry, ()>::new("shiranami-init")
                .js_init_script(init_script)
                .build(),
        );

    // The updater plugin is registered only on a build that has one, behind the
    // *same* predicate `crate::updater::build` uses — so "the plugin is loaded"
    // and "the seam is filled" cannot disagree.
    //
    // This is not an optimisation. `tauri_plugin_updater` deserializes
    // `plugins.updater` from `tauri.conf.json` at init and **fails the whole
    // builder** when the key is absent: `invalid type: null, expected struct
    // Config`. That section carries the endpoints and the minisign public key,
    // which Phase 19 provisions — so until it does, registering this plugin
    // unconditionally means no build starts at all, on any platform. Found by
    // the first `pnpm tauri:dev` boot.
    if updater::is_supported(e2e) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    // Launch at startup: registered behind the same predicate that decides
    // whether anything writes through it (`system::watch_autostart` below), so
    // a development build neither loads the plugin nor leaves a login item
    // pointing at its target directory. The default macOS launcher is a Launch
    // Agent; Windows uses the `HKCU` Run key.
    if system::autostart_enabled(e2e) {
        builder = builder.plugin(tauri_plugin_autostart::Builder::new().build());
    }

    // The embedded W3C WebDriver server the Phase 18 E2E suite drives (§8 ring
    // 3). It is behind a Cargo feature rather than `debug_assertions` so that
    // the crate is not even compiled into an ordinary `pnpm tauri:dev` build,
    // and a release build cannot grow an HTTP control surface by accident.
    //
    // The plugin listens only when the harness passes `TAURI_WEBDRIVER_PORT`,
    // and it registers no commands, so it needs no entry in
    // `capabilities/default.json` — which is fortunate, since capabilities are
    // baked at build time and could not be made conditional on a feature.
    #[cfg(feature = "e2e")]
    {
        builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    }

    if let Some(client) = sentry_enabled {
        // Only when consent, packaging and a DSN all agreed.
        //
        // `init_with_no_injection` rather than `init`: the injecting variant
        // installs its own browser-side Sentry SDK into the webview, a second,
        // unscrubbed client. The renderer instead runs its own consent-gated,
        // scrubbed `@sentry/react` (`apps/web/src/lib/sentry.ts`) whose
        // transport hands envelopes to this plugin's `envelope` command, so
        // they are captured by this client and pass `core::scrub` again.
        builder = builder.plugin(tauri_plugin_sentry::init_with_no_injection(client.as_ref()));
    }

    let app = builder
        // §2.8 step 4's remaining plugins, in its order. Deep-link comes
        // straight after single-instance, because the cold-start and
        // second-instance paths are the same mechanism.
        .plugin(tauri_plugin_deep_link::init())
        // Both dialog and opener are reached from Rust only:
        // `capabilities/default.json` grants neither its JS permission, so the
        // webview cannot call `open_path` or open a picker except through a
        // command that validates the argument first. Granting `opener:default`
        // would hand the renderer an unguarded `reveal_item_in_dir` and make
        // `crate::paths::ensure_allowed` decorative.
        .plugin(tauri_plugin_dialog::init())
        // The click interceptor is off for the same reason: it is the plugin's
        // one webview-reachable behaviour, and nothing in the renderer opens
        // external links through an `<a target="_blank">`.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        // `tauri-plugin-os` gives the shim an exact platform string. Its
        // `bridge/environment.ts` currently sniffs the user agent and documents
        // that as a stand-in "until Phase 16 registers the plugin".
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Phase 14 lane 6's two holders. Unlike `AppState` these open nothing
        // and order against nothing — both are `Default` and purely in-memory.
        .manage(compact::CompactModeState::default())
        .manage(commands::debug::DebugSampler::default())
        // Sanctuary Mode's display-sleep assertion: also `Default`, also
        // purely in-memory — the guard object inside is the whole state.
        .manage(commands::window::SleepInhibitor::default())
        // The cold-start deep link's holding slot. On the builder, not in
        // `setup`, because `setup` dispatches the Windows launch link below and
        // the slot has to exist by then; see `deep_link`'s module docs.
        .manage(deep_link::PendingDeepLink::default())
        // A reload leaves no listener until the new page drains the slot again.
        .on_page_load(deep_link::on_page_load)
        .manage(system)
        .invoke_handler(specta.invoke_handler())
        .setup(move |app| {
            // Required for the typed events to be addressable from the webview.
            specta.mount_events(app);

            let handle = app.handle().clone();

            // `block_on` is correct *here* and almost nowhere else: `setup` runs
            // on the main thread before the event loop starts, so it is not a
            // runtime worker and nothing is waiting on it. Every stage below has
            // to complete before the first command can be answered.
            let booted = match tauri::async_runtime::block_on(boot::sequence::finish(
                &handle,
                &mut preflight,
            )) {
                Ok(booted) => booted,
                // §3.1 step 7. The refusal was already true — an `Err` here
                // aborts `build()` — but it was silent: a user who
                // double-clicked an icon has no stderr to read the panic
                // on, so the app simply failed to appear. The dialog is
                // what makes "refuse to start" a *clear* error rather than
                // an absent one.
                Err(error) => {
                    boot::refuse::refuse_to_start(&handle, &error);
                    return Err(Box::new(error));
                }
            };

            let folders = std::sync::Arc::clone(&booted.folders);
            app.manage(booted.state);
            app.manage(folders);
            // The cancel slots. Without these, `library:scan-cancel`,
            // `metadata:enrich-cancel`, `audio:loudness-cancel` and their v2
            // siblings fail at runtime with "state not managed" — an accumulated
            // Phase 16 obligation, and one with no compile-time signal at all.
            app.manage(commands::library::ScanSlot::default());
            app.manage(commands::metadata::EnrichRuns::default());
            app.manage(commands::loudness::LoudnessRuns::default());
            app.manage(commands::analysis::AnalysisRuns::default());
            app.manage(commands::doctor::DoctorRuns::default());
            app.manage(commands::lyrics::LyricsSaveRuns::default());
            // Keeps the log appender's worker and the Sentry client alive for
            // the process's lifetime; both flush on drop.
            app.manage(preflight.logging);
            if let Some(guard) = preflight.sentry.take() {
                app.manage(guard);
            }

            if let Some(main) = app.get_webview_window("main") {
                window::configure(&main);
                preflight.timer.stage(boot::timer::Stage::Window);
            }

            // §1.2's cold-start measurement line.
            preflight.timer.finish();

            // §2.8 step 7: no tray, no media keys, no Discord, no updater.
            if !e2e {
                match tray::Tray::install(&handle, tray::labels(&preflight.settings)) {
                    Ok(tray) => {
                        app.manage(tray);
                        tray::watch_language(&handle, &preflight.settings);
                    }
                    // v1 wrapped `createTray` in its own try/catch: a desktop
                    // environment with no tray is a degraded app, not a failed
                    // launch.
                    Err(error) => tracing::warn!(%error, "could not create the tray"),
                }
            }
            if system::autostart_enabled(e2e) {
                system::watch_autostart(&handle, &preflight.settings);
            }
            shortcuts::register(&handle, e2e);
            if !e2e {
                audio_session::spawn();
            }
            // macOS has no runtime claim; its links arrive as
            // `RunEvent::Opened` in the run loop below.
            #[cfg(not(target_os = "macos"))]
            deep_link::register(&handle);

            // v1 never handled a cold-start deep link — its argv scan lived in
            // the `second-instance` handler only — so clicking a share link with
            // the app closed opened the app and dropped the link. The renderer
            // is not listening yet, so this lands in `PendingDeepLink` and is
            // drained when the bridge first subscribes.
            if let Some(url) = deep_link::initial_argument() {
                let handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    deep_link::dispatch(&handle, &url);
                });
            }

            // §2.8 step 6: everything with no first-paint dependency.
            boot::reconcile::spawn(&handle, e2e, &booted.handles);
            watch::install(&handle, e2e);

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start the Shiranami desktop shell");

    app.run(|app, event| match event {
        // Every way out reaches one of these two, and both set the quit flag
        // before anything else so no close issued on the way can be hidden.
        // `Exit` alone is how Cmd+Q arrives on macOS: `applicationWillTerminate`
        // becomes tao's `LoopDestroyed` with no `ExitRequested` before it, so
        // until this arm the media server was never stopped on Cmd+Q.
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
            system::begin_quit(app);
            shutdown(app);
        }
        // A dock click on macOS. With close to tray on, the window is hidden
        // rather than gone, and this is the only way back other than the tray.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => focus_main_window(app),
        // A `shiranami://` link on macOS, including the one that launched the
        // app: that one arrives before `setup` runs, which only this callback
        // is early enough to hear. See `deep_link`'s module docs.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => deep_link::on_opened(app, &urls),
        _ => {}
    });
}

/// Stop the loopback server on the way out, then flush the log.
///
/// §2.4 makes this the server's documented lifetime: *"started in `setup()` …
/// shut down on `ExitRequested`"*. The download queue is stopped too: its
/// children carry `kill_on_drop(true)` (R20), but the process ends without
/// dropping them. Every other background task is a runtime task that dies with
/// the process.
///
/// # The three lines this writes are the phase's evidence
///
/// Phases 16 and 17 both recorded that this path had never been exercised: a
/// dev run terminated by signal never reaches `ExitRequested`, and no automation
/// harness could deliver a real quit. Phase 18's E2E suite can, so the path now
/// says so in the log — and the flush below is what makes those lines survive
/// `tao`'s `std::process::exit`, which runs no destructors and was silently
/// eating the tail of every session's log.
///
/// # Once, whichever event gets here first
///
/// A tray Quit produces `ExitRequested` and then `Exit`; Cmd+Q on macOS
/// produces `Exit` only. The guard makes the second arrival a no-op rather
/// than a second `block_on` against a server that has already stopped.
fn shutdown(app: &tauri::AppHandle) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| shutdown_once(app));
}

fn shutdown_once(app: &tauri::AppHandle) {
    tracing::info!("exit requested; shutting down");
    watch::stop(app);
    stop_downloads(app);
    stop_phone_sync(app);
    stop_media_server(app);
    tracing::info!("graceful shutdown complete");

    // Last, because the file appender's worker is joined here and anything
    // logged afterwards would reach the console layer only.
    if let Some(logging) = app.try_state::<infra::logging::LogGuard>() {
        logging.flush();
    }
}

/// The §2.4 half of [`shutdown`], split out so the flush cannot be skipped by an
/// early return on a process that never finished booting.
///
/// # This used to be an `Arc::try_unwrap`, and it never once succeeded
///
/// `ServeHandle::shutdown` consumed `self`, so reaching it meant unwrapping the
/// `Arc` that `Deferred` holds — and `Deferred` *is* one of the references, kept
/// alive by the `AppState` this function has to borrow to find the handle at
/// all. The count was therefore never below two and the unwrap always took its
/// `Err` arm, logging "the media server is still referenced" and leaving the
/// listener to `process::exit`. Nothing user-visible broke, which is why three
/// phases of review missed it: the process died a moment later either way.
///
/// The first E2E run of this path caught it on the first try. `shutdown` now
/// takes `&self`, so the shared reference is enough and there is no unwrap left
/// to fail.
///
/// # The wait is bounded
///
/// This runs on the main thread with the webview still alive, and a radio
/// stream never ends, so an unbounded graceful shutdown froze Cmd+Q, the tray's
/// Quit and the updater's restart for as long as radio played.
/// `ServeHandle::shutdown` ends the stream on its signal and gives up on any
/// other open response after `shiranami_serve::SHUTDOWN_GRACE`.
fn stop_media_server(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<state::AppState>() else {
        return;
    };
    let Some(serve) = state.deferred().serve.as_ref() else {
        return;
    };

    tauri::async_runtime::block_on(serve.shutdown());
    tracing::info!("the loopback media server is stopped");
}

/// How long closing the app waits for its downloads to stop.
const STOP_DOWNLOADS_WITHIN: std::time::Duration = std::time::Duration::from_secs(2);

/// Stop the running downloads, which start again on the next launch.
fn stop_downloads(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<state::AppState>() else {
        return;
    };
    let Some(queue) = state.deferred().downloads.as_ref() else {
        return;
    };
    if !tauri::async_runtime::block_on(queue.shut_down(STOP_DOWNLOADS_WITHIN)) {
        tracing::warn!("a download did not stop before the app closed");
    }
}

/// Stop the LAN sync listener if the user left it on. Bounded like the media
/// server's shutdown, and a no-op when sync never ran.
fn stop_phone_sync(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<state::AppState>() else {
        return;
    };
    let Some(sync) = state.deferred().phone_sync.as_ref() else {
        return;
    };
    tauri::async_runtime::block_on(sync.shutdown());
}

/// Brings the existing main window back to the foreground.
fn focus_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // A window that refuses to focus is not worth aborting a launch over.
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}
