import { useState, useCallback, useEffect, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '@/lib/utils';
import { VIEW_TRANSITION } from '@/lib/motion';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { IS_ELECTRON, IS_E2E } from '@/lib/platform';
import { PLAYER_BAR_HEIGHT, VISUALIZER_HEIGHT, PLAYER_BAR_PLUS_VIZ } from '@/lib/layout';
import { Sidebar } from '@/components/shared/Sidebar';
import { TopBar } from '@/components/shared/TopBar';
import { SplashScreen } from '@/components/splash/SplashScreen';
import { PlayerBar } from '@/components/player';
import { CompactPlayer } from '@/components/player/CompactPlayer';
import { MediaSessionSync } from '@/components/player/MediaSessionSync';
import { LibraryView } from '@/components/library/LibraryView';
import { FavoritesView } from '@/components/favorites/FavoritesView';
import { PlaylistsView } from '@/components/playlists/PlaylistsView';
import { AmbientBackground } from '@/components/shared/AmbientBackground';
import { ThemeBackground } from '@/components/shared/ThemeBackground';
import { SidePanel } from '@/components/shared/SidePanel';
import { VisualizerStrip } from '@/components/shared/VisualizerStrip';
import { SupportBanner } from '@/components/shared/SupportBanner';
import { WindDownOverlay } from '@/components/shared/WindDownOverlay';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';

const OverviewView = lazy(() => import('@/components/overview/OverviewView/OverviewView'));
const LyricsRepairDialog = lazy(
  () => import('@/components/lyrics/LyricsRepairDialog/LyricsRepairDialog')
);
const SettingsView = lazy(() => import('@/components/settings/SettingsView/SettingsView'));
const SearchView = lazy(() => import('@/components/search/SearchView/SearchView'));
const HistoryView = lazy(() => import('@/components/history/HistoryView/HistoryView'));
const RadioView = lazy(() => import('@/components/radio/RadioView/RadioView'));
const MixesView = lazy(() => import('@/components/mixes/MixesView/MixesView'));
const PlaylistImportView = lazy(
  () => import('@/components/playlist-import/PlaylistImportView/PlaylistImportView')
);
const SmartPlaylistsView = lazy(
  () => import('@/components/smart-playlists/SmartPlaylistsView/SmartPlaylistsView')
);
const NowPlayingView = lazy(() => import('@/components/now-playing/NowPlayingView/NowPlayingView'));
const SanctuaryView = lazy(() => import('@/components/sanctuary/SanctuaryView/SanctuaryView'));
const DownloadsView = lazy(() => import('@/components/downloads/DownloadsView/DownloadsView'));
const PlaylistDetailView = lazy(
  () => import('@/components/playlists/PlaylistDetailView/PlaylistDetailView')
);
// Dev-only: the import expression is dead code in prod (the ternary collapses
// to `null`), so Rollup never emits the chunk for a production build.
const DebugOverlay = import.meta.env.DEV
  ? lazy(() => import('@/components/debug/DebugOverlay').then(m => ({ default: m.DebugOverlay })))
  : null;
const KeyboardShortcutsHelp = lazy(
  () => import('@/components/shared/KeyboardShortcutsHelp/KeyboardShortcutsHelp')
);
// One chunk for all four; see the module.
const rootDialogs = () => import('@/components/shared/rootDialogs');
const ShareDialogManager = lazy(() => rootDialogs().then(m => ({ default: m.ShareDialogManager })));
const TrackEnrichDialogManager = lazy(() =>
  rootDialogs().then(m => ({ default: m.TrackEnrichDialogManager }))
);
const EditTagsDialogManager = lazy(() =>
  rootDialogs().then(m => ({ default: m.EditTagsDialogManager }))
);
const ChapterSplitDialog = lazy(() => rootDialogs().then(m => ({ default: m.ChapterSplitDialog })));
const OnboardingWizard = lazy(
  () => import('@/components/onboarding/OnboardingWizard/OnboardingWizard')
);
const NamingCeremony = lazy(() => import('@/components/companion/NamingCeremony/NamingCeremony'));
import { useAudioEngine } from '@/hooks/useAudioEngine';
import { useAmbience } from '@/hooks/useAmbience';
import { useMediaSession } from '@/hooks/useMediaSession';
import { useLibraryActions } from '@/hooks/useLibraryActions';
import { useLibrarySync } from '@/hooks/useLibrarySync';
import { usePlayerPreferences } from '@/hooks/usePlayerPreferences';
import { usePlaybackResume } from '@/hooks/usePlaybackResume';
import { useUpdateNotifications } from '@/hooks/useUpdateNotifications';
import { useSystemNotices } from '@/hooks/useSystemNotices';
import { useRadioNowPlayingBridge } from '@/hooks/useRadioNowPlaying';
import { useRadioDiaryRecorder } from '@/hooks/useRadioDiaryRecorder';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useSanctuaryAutoEnter } from '@/hooks/useSanctuaryAutoEnter';
import { useTempoBreathingPublisher } from '@/hooks/useTempoBreathing';
import { useReconcileCustomTheme } from '@/hooks/queries/useBackgroundLibrary';
import { useDebugPanel } from '@/hooks/useDebugPanel';
import { DevProfiler } from '@/components/debug/DevProfiler';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useUIStore } from '@/stores/useUIStore';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { useCompactStore } from '@/stores/useCompactStore';
import { useSanctuaryStore } from '@/stores/useSanctuaryStore';
import { useLayoutStore } from '@/stores/useLayoutStore';
import { useViewStore } from '@/stores/useViewStore';
import { useDownloadStore } from '@/stores/useDownloadStore';
import { useDownloadQueueStore } from '@/stores/useDownloadQueueStore';
import { useDownloadQueueImporter, hydrateDownloadQueue } from '@/hooks/useDownloadQueueImporter';
import { useFolderWatch } from '@/hooks/useFolderWatch';
import { useMetadataEnrichStore } from '@/stores/useMetadataEnrichStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useOnboardingStore } from '@/stores/useOnboardingStore';
import { useSupportBannerStore } from '@/stores/useSupportBannerStore';
import { useTelemetryStore } from '@/stores/useTelemetryStore';
// Side-effect import: rehydrates the persisted accent override and applies it
// to :root at startup. The store's only UI lives in lazy-loaded Settings, so
// without this a custom accent would not apply until Settings is opened.
import '@/stores/useAccentStore';
import { AmbientColorProvider } from '@/hooks/useAmbientColor';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { hydrateLanguageFromStore } from '@/lib/i18n';

function App() {
  const [splashDone, setSplashDone] = useState(false);
  const handleSplashDismissed = useCallback(() => setSplashDone(true), []);

  const onboardingCompleted = useOnboardingStore(s => s.hasCompletedOnboarding);
  const hydrateOnboarding = useOnboardingStore(s => s.hydrateOnboarding);
  const hydrateSupportBanner = useSupportBannerStore(s => s.hydrateSupportBanner);
  const hydrateTelemetry = useTelemetryStore(s => s.hydrate);
  // Under the e2e harness, treat onboarding as done so specs land on the app
  // shell instead of the first-run wizard (fresh userDataDir → never completed).
  const [onboardingDone, setOnboardingDone] = useState(onboardingCompleted || IS_E2E);
  // Mirror the durable store flag locally so the wizard appears/disappears in
  // step with it — covers both replay (true→false from Settings) and boot-time
  // hydration (false→true from the electron-store mirror).
  useEffect(() => {
    if (IS_E2E) return;
    setOnboardingDone(onboardingCompleted);
  }, [onboardingCompleted]);
  const handleOnboardingComplete = useCallback(() => setOnboardingDone(true), []);

  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();

  useAudioEngine();
  useAmbience();
  useMediaSession();
  usePlayerPreferences();
  const {
    isLoading: libraryLoading,
    isError: libraryError,
    refetch: refetchLibrary,
  } = useLibrarySync();
  usePlaybackResume(splashDone);

  useEffect(() => {
    if (!libraryError) return;
    toast.error(t('failedLoadLibrary', { ns: 'toast' }), {
      id: 'library-load-error',
      action: {
        label: t('retry', { ns: 'common' }),
        onClick: () => {
          void refetchLibrary();
        },
      },
    });
  }, [libraryError, refetchLibrary, t]);
  useUpdateNotifications();
  useSystemNotices();
  useRadioNowPlayingBridge();
  useRadioDiaryRecorder();
  useKeyboardShortcuts();
  useSanctuaryAutoEnter();
  useTempoBreathingPublisher();
  useReconcileCustomTheme();
  const debugOpen = useDebugPanel();

  useEffect(() => {
    hydrateLanguageFromStore();
  }, []);

  useEffect(() => {
    void hydrateOnboarding();
  }, [hydrateOnboarding]);

  useEffect(() => {
    void hydrateSupportBanner();
  }, [hydrateSupportBanner]);

  useEffect(() => {
    void hydrateTelemetry();
  }, [hydrateTelemetry]);

  // Auto-collapse sidebar on narrow viewports
  const setSidebarCollapsed = useUIStore(s => s.setSidebarCollapsed);
  useEffect(() => {
    const mql = window.matchMedia('(max-width: 900px)');
    const handleChange = (e: MediaQueryListEvent | MediaQueryList) => {
      if (e.matches) setSidebarCollapsed(true);
    };
    handleChange(mql);
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, [setSidebarCollapsed]);

  const { handleOpenFile, handleOpenFolder, isScanning } = useLibraryActions();
  const currentTrack = usePlaybackStore(s => s.currentTrack);
  const activeView = useViewStore(s => s.activeView);
  const rightPanel = useViewStore(s => s.rightPanel);
  const sidePanelSide = useLayoutStore(s => s.sidePanelSide);
  const selectedPlaylistId = useViewStore(s => s.selectedPlaylistId);
  const showVisualizer = useUIStore(s => s.showVisualizer);
  const visualizerPosition = useLayoutStore(s => s.visualizerPosition);
  const compactMode = useCompactStore(s => s.compactMode);
  const repairingLyrics = useLyricsRepairStore(s => s.track !== null);
  const sanctuaryActive = useSanctuaryStore(s => s.sanctuaryActive);
  // Sanctuary replaces the whole shell (sidebar, top bar, player bar) with the
  // fullscreen immersive player; the z-0 theme/bloom layers stay mounted
  // beneath it. Compact mode wins if both are somehow set.
  const showSanctuary = sanctuaryActive && !compactMode;
  const lowPerformanceMode = useUIStore(s => s.lowPerformanceMode);
  // Lyrics/queue panel shows beside the center views except in now-playing,
  // where both are inline. Which side it docks on comes from useLayoutStore.
  const showSidePanel =
    !!currentTrack &&
    activeView !== 'now-playing' &&
    (rightPanel === 'lyrics' || rightPanel === 'queue');
  // Visualizer strip is hidden in now-playing and in low-performance mode;
  // whether it docks top or bottom comes from useLayoutStore.
  const showVisualizerStrip =
    !!currentTrack && showVisualizer && !lowPerformanceMode && activeView !== 'now-playing';
  const updateDependencyInstall = useDownloadStore(s => s.updateDependencyInstall);
  const updateEnrichProgress = useMetadataEnrichStore(s => s.updateProgress);

  useEffect(() => {
    if (!IS_ELECTRON) return;
    const cleanup = window.electronAPI.downloader.onDependencyInstallProgress(progress => {
      updateDependencyInstall(progress);
    });
    return cleanup;
  }, [updateDependencyInstall]);

  // Hydrate + subscribe to the main-process download queue. The importer hook
  // (mounted below) is the single owner of library import for queued downloads.
  useEffect(() => {
    if (!IS_ELECTRON) return;
    hydrateDownloadQueue();
    const cleanup = window.electronAPI.downloader.onQueueState(
      useDownloadQueueStore.getState().applySnapshot
    );
    return cleanup;
  }, []);

  useDownloadQueueImporter();
  // Rescan the folders the shell's watcher reports as changed.
  useFolderWatch();

  useEffect(() => {
    if (!IS_ELECTRON) return;
    const cleanup = window.electronAPI.metadata.onEnrichProgress(progress => {
      updateEnrichProgress(progress);
    });
    return cleanup;
  }, [updateEnrichProgress]);

  useEffect(() => {
    if (!IS_ELECTRON) return;

    // A large scan fires one progress event per parsed file (~50k for a big
    // library), and each event committed straight to the store re-renders
    // ScanProgressCard. Coalesce to ~10 commits/sec: keep only the latest
    // event between ticks, but ALWAYS flush the final event (fileIndex reaches
    // fileCount) immediately so the bar never sticks below 100%.
    const THROTTLE_MS = 100;
    let pending: { filePath: string; fileIndex: number; fileCount: number; ok: boolean } | null =
      null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      timer = null;
      if (pending) {
        useLibraryStore.getState().updateScanProgress(pending);
        pending = null;
      }
    };

    const cleanup = window.electronAPI.library.onScanProgress(p => {
      const isFinal = p.fileCount > 0 && p.fileIndex >= p.fileCount;
      if (isFinal) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        pending = null;
        useLibraryStore.getState().updateScanProgress(p);
        return;
      }
      pending = p;
      if (!timer) timer = setTimeout(flush, THROTTLE_MS);
    });

    return () => {
      if (timer) clearTimeout(timer);
      // Flush any straggler so the store reflects the last event the scan sent.
      if (pending) useLibraryStore.getState().updateScanProgress(pending);
      pending = null;
      cleanup();
    };
  }, []);

  return (
    <>
      {/* Isolated leaf: owns the currentTime media-session side-effects so the
          root App tree does not re-render on every 250ms time tick. */}
      <MediaSessionSync />

      {/* Set once the shell is up and the library has answered: what capture
          tools (showcase.config.mjs) and specs wait on before the first shot. */}
      {splashDone && onboardingDone && !libraryLoading && !libraryError && (
        <span data-testid="app-ready" hidden />
      )}

      <SplashScreen
        isLoading={libraryLoading}
        isError={libraryError}
        onDismissed={handleSplashDismissed}
      />

      {splashDone && !onboardingDone && (
        <ErrorBoundary viewName="OnboardingWizard">
          <Suspense fallback={null}>
            <OnboardingWizard onComplete={handleOnboardingComplete} />
          </Suspense>
        </ErrorBoundary>
      )}

      {splashDone && onboardingDone && (
        <AmbientColorProvider>
          <div
            className={cn(
              'h-full w-full bg-background text-foreground overflow-hidden relative',
              !compactMode && 'flex',
              IS_ELECTRON && 'rounded-t-[10px]'
            )}
          >
            <ThemeBackground />
            <AmbientBackground />
            {/* Wind-down dim + closing line. Fixed at z-[60] (over the shell,
                under splash/toasts) and pointer-events-none, so it composes
                above the theme/ambient layers without blocking anything. */}
            <ErrorBoundary viewName="WindDownOverlay">
              <WindDownOverlay />
            </ErrorBoundary>
            <ErrorBoundary viewName="CommandPalette">
              <CommandPalette />
            </ErrorBoundary>
            {debugOpen && DebugOverlay && (
              <Suspense fallback={null}>
                <DebugOverlay />
              </Suspense>
            )}
            <ErrorBoundary viewName="KeyboardShortcutsHelp">
              <Suspense fallback={null}>
                <KeyboardShortcutsHelp />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary viewName="ShareDialogManager">
              <Suspense fallback={null}>
                <ShareDialogManager />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary viewName="TrackEnrichDialogManager">
              <Suspense fallback={null}>
                <TrackEnrichDialogManager />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary viewName="EditTagsDialogManager">
              <Suspense fallback={null}>
                <EditTagsDialogManager />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary viewName="ChapterSplitDialog">
              <Suspense fallback={null}>
                <ChapterSplitDialog />
              </Suspense>
            </ErrorBoundary>
            {/* The companion's one-time naming moment — self-gating (stage,
                name, ceremony flag), so mounting it is unconditional. */}
            <ErrorBoundary viewName="NamingCeremony">
              <Suspense fallback={null}>
                <NamingCeremony />
              </Suspense>
            </ErrorBoundary>

            {repairingLyrics && (
              <ErrorBoundary viewName="LyricsRepairDialog">
                <Suspense fallback={null}>
                  <LyricsRepairDialog />
                </Suspense>
              </ErrorBoundary>
            )}

            {compactMode && (
              <ErrorBoundary viewName="CompactPlayer" compact>
                <CompactPlayer />
              </ErrorBoundary>
            )}

            {showSanctuary && (
              <ErrorBoundary viewName="SanctuaryView">
                <Suspense fallback={null}>
                  <SanctuaryView />
                </Suspense>
              </ErrorBoundary>
            )}

            {!compactMode && !showSanctuary && (
              <>
                {/* Skip to content link for keyboard users */}
                <a
                  href="#main-content"
                  className="sr-only focus:not-sr-only focus:absolute focus:z-[9999] focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:rounded-lg focus:bg-primary focus:text-primary-foreground focus:text-sm focus:font-medium"
                >
                  Skip to main content
                </a>

                {/* Sidebar */}
                <ErrorBoundary viewName="Sidebar" compact>
                  <Sidebar />
                </ErrorBoundary>

                {/* Main content area */}
                <div className="flex-1 flex flex-col min-w-0 relative">
                  {/* Support launch banner — shown once ever, after onboarding */}
                  <SupportBanner />

                  <ErrorBoundary viewName="TopBar" compact>
                    <TopBar
                      onAddFile={handleOpenFile}
                      onAddFolder={handleOpenFolder}
                      isScanning={isScanning}
                    />
                  </ErrorBoundary>

                  <main
                    id="main-content"
                    aria-label={t(activeView, { ns: 'sidebar', defaultValue: activeView })}
                    className="flex-1 flex overflow-hidden min-h-0 relative"
                    style={{
                      paddingBottom:
                        activeView === 'now-playing'
                          ? undefined
                          : showVisualizerStrip && visualizerPosition === 'bottom'
                            ? PLAYER_BAR_PLUS_VIZ
                            : currentTrack
                              ? PLAYER_BAR_HEIGHT
                              : undefined,
                      paddingTop:
                        showVisualizerStrip && visualizerPosition === 'top'
                          ? VISUALIZER_HEIGHT
                          : undefined,
                    }}
                  >
                    <AnimatePresence initial={false}>
                      {showSidePanel && sidePanelSide === 'left' && <SidePanel side="left" />}
                    </AnimatePresence>

                    {/* Center content */}
                    <div className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                          key={activeView}
                          className="flex-1 min-w-0 min-h-0 flex flex-col"
                          initial={reducedMotion ? false : VIEW_TRANSITION.initial}
                          animate={reducedMotion ? undefined : VIEW_TRANSITION.animate}
                          exit={reducedMotion ? undefined : VIEW_TRANSITION.exit}
                          transition={VIEW_TRANSITION.transition}
                        >
                          {activeView === 'overview' && (
                            <ErrorBoundary viewName="OverviewView">
                              <Suspense fallback={null}>
                                <DevProfiler id="overview">
                                  <OverviewView />
                                </DevProfiler>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'library' && (
                            <ErrorBoundary viewName="LibraryView">
                              <DevProfiler id="library">
                                <LibraryView />
                              </DevProfiler>
                            </ErrorBoundary>
                          )}
                          {activeView === 'playlists' && (
                            <ErrorBoundary viewName="PlaylistsView">
                              {selectedPlaylistId ? (
                                <Suspense fallback={null}>
                                  <PlaylistDetailView />
                                </Suspense>
                              ) : (
                                <PlaylistsView />
                              )}
                            </ErrorBoundary>
                          )}
                          {activeView === 'favorites' && (
                            <ErrorBoundary viewName="FavoritesView">
                              <FavoritesView />
                            </ErrorBoundary>
                          )}
                          {activeView === 'history' && (
                            <ErrorBoundary viewName="HistoryView">
                              <Suspense fallback={null}>
                                <HistoryView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'mixes' && (
                            <ErrorBoundary viewName="MixesView">
                              <Suspense fallback={null}>
                                <MixesView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'search' && (
                            <ErrorBoundary viewName="SearchView">
                              <Suspense fallback={null}>
                                <SearchView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'import-playlist' && (
                            <ErrorBoundary viewName="PlaylistImportView">
                              <Suspense fallback={null}>
                                <PlaylistImportView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'smart-playlists' && (
                            <ErrorBoundary viewName="SmartPlaylistsView">
                              <Suspense fallback={null}>
                                <SmartPlaylistsView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'radio' && (
                            <ErrorBoundary viewName="RadioView">
                              <Suspense fallback={null}>
                                <RadioView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'now-playing' && (
                            <ErrorBoundary viewName="NowPlayingView">
                              <Suspense fallback={null}>
                                <NowPlayingView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'downloads' && (
                            <ErrorBoundary viewName="DownloadsView">
                              <Suspense fallback={null}>
                                <DownloadsView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                          {activeView === 'settings' && (
                            <ErrorBoundary viewName="SettingsView">
                              <Suspense fallback={null}>
                                <SettingsView />
                              </Suspense>
                            </ErrorBoundary>
                          )}
                        </motion.div>
                      </AnimatePresence>
                    </div>

                    <AnimatePresence initial={false}>
                      {showSidePanel && sidePanelSide === 'right' && <SidePanel side="right" />}
                    </AnimatePresence>

                    {showVisualizerStrip && <VisualizerStrip />}
                  </main>

                  {/* Player bar (hidden in now-playing view — controls are inline) */}
                  {activeView !== 'now-playing' && (
                    <ErrorBoundary viewName="PlayerBar" compact>
                      <DevProfiler id="player">
                        <PlayerBar />
                      </DevProfiler>
                    </ErrorBoundary>
                  )}
                </div>
              </>
            )}
          </div>
        </AmbientColorProvider>
      )}
    </>
  );
}

export default App;
