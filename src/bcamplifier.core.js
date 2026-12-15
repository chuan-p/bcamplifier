import { createTrackData, normalizeReleaseData } from "./data/release-data.js";
import { scheduleFanTagBackgroundFill, setupFanTagSearch } from "./data/tag-index.js";
import {
    buildArtistMusicFeed,
    buildFanTagSearchNativeRelease,
    handleArtistMusicNativeLoadMoreClick,
    hasFanCollectionContextMutation,
    isCurrentFanProfileOwner,
    isOwnFanTrackCard,
    markFanCollectionGridDirtyFromMutation,
    rearmArtistMusicFeedCardObservers,
    scheduleArtistMusicFeedSync,
    scheduleArtistMusicFeedVisibleFetch,
    scheduleFanCollectionFeedContextSync,
    setupFanCollectionSearchPrefetch,
    setupFanCollectionTabObserver,
} from "./features/feed/artist-music-feed.js";
import { isFullDiscographyCard, mergeAdjacentTrackPurchaseCards } from "./features/feed/card-merge.js";
import {
    applyReleaseShellLoadingState,
    clearReleaseShellLoadingState,
    fetchAndRender,
    findContentColumn,
    mountEnhancementShell,
    playOwnFanTrackAfterLoadingStream,
    renderArtistMusicCardInitialData,
    renderReleaseData,
    toggleDetails,
} from "./features/feed/card-renderer.js";
import {
    checkForPlaybackPauseRequest,
    ensurePlayerShell,
    handleDocumentAudioPlay,
    openStandaloneSettingsFromExtension,
    playMergedTrackTitle,
    refreshTagSearchSettingProgress,
    setupNativePlaybackInterception,
    setupPlayerKeyboardShortcuts,
    setupPlayerMenuDismissal,
    setupSharedAudio,
    setupWaypointNavigation,
    subscribeToPlaybackPauseRequests,
    togglePlayerSettingsFromExtension,
} from "./features/player/player.js";
import {
    clearPlayerWishlistStateRetry,
    setFavoriteButtonState,
    syncFavoriteButtonState,
} from "./features/player/player-wishlist.js";
import { recordSupportPromptActiveDay } from "./features/player/support-prompt.js";
import { setupCheckoutItemRemoval } from "./features/checkout/checkout-item-removal.js";
import {
    applyPendingOwnedReleaseCollectionSearch,
    setupOwnedReleaseCollectionHandoff,
    setupOwnedReleaseLinkVerification,
    setupReleasePageBuyAutofill,
    setupReleasePageKeyboardShortcuts,
    setupUnavailableReleaseLinkGuard,
} from "./features/release/release-page.js";
import { tryHandleEmbeddedTrackActionHelper } from "./features/release/track-actions.js";
import {
    BUILD_ID,
    CONFIG,
    ENHANCED_ATTR,
    ENHANCEMENT_CSS,
    EXCLUDED_SECTION_SELECTOR,
    FEED_CARD_ROOT_SELECTOR,
    HIDDEN_SUPPORTED_ATTR,
    INTERNAL_MUTATION_SELECTOR,
    LOADING_EXTRA_CONTEXT_TEXT,
    MERGED_CHILD_ATTR,
    OBSERVED_ATTR,
    PLAYBACK_PAUSE_POLL_MS,
    RELEASE_LINK_SELECTOR,
    RETRYABLE_SKIP_ATTR,
    SCRIPT_VERSION,
    SKIP_REASON_ATTR,
    STATE,
} from "./state.js";
import {
    clearNodeMemoDeep,
    el,
    getCardArtUrl,
    getMatchingRootOrDescendants,
    incrementDebugCounter,
    invalidateNodeMemoCache,
    markDebugState,
} from "./utils/dom.js";
import {
    getCardPrimaryReleaseUrl,
    getCardReleaseRequestContext,
    getStoryRoot,
    isAlsoBoughtRecommendationCard,
    isMalformedFeedCard,
    looksLikeFeedCard,
} from "./features/feed/card-dom.js";
import {
    registerCardRenderHooks,
    registerFeedRuntimeHooks,
    registerPlayerUiHooks,
    registerTagIndexUiHooks,
} from "./utils/hooks.js";
import { getExternalHostApi } from "./utils/host-bridge.js";
import {
    getCardController,
    getEnhancerPageKind,
    isArtistMusicPage,
    isCheckoutPage,
    isCurrentFanCollectionPage,
    isFeedEnhancerPage,
    loadUserSettings,
    setCardController,
    subscribeToUserSettingsChanges,
} from "./utils/page.js";
import { cleanText, normalizedText } from "./utils/text-format.js";
import {
    isBandcampFanCollectionPageUrl,
    isBandcampFanProfileUrl,
    normalizeReleaseUrl,
} from "./utils/url.js";

const coreState = {
    releaseFetchResumeTimer: 0,
    globalBridgeInitialized: false,
    scanTimer: 0,
    pendingScanRoots: new Set(),
    pendingFullScan: false,
    mutationObserver: null,
    autoFetchDrainScheduled: false,
    activeAutoFetchCount: 0,
    autoFetchSequence: 0,
    peakAutoFetchCount: 0,
    playbackPauseMonitorTimer: 0,
};

export function init() {
    if (
        document.documentElement.getAttribute(
            "data-bcampx-script-loaded",
        ) === "true"
    ) {
        markDebugState("data-bcampx-duplicate", "true");
        try {
            console.warn(
                "[bcamplifier] another copy is already running on this page; disable the duplicate extension or userscript.",
            );
        } catch (_error) {
            // Console access is a diagnostic only.
        }
        return;
    }
    markDebugState("data-bcampx-script-loaded", "true");
    markDebugState("data-bcampx-version", SCRIPT_VERSION);
    markDebugState("data-bcampx-build", BUILD_ID);
    registerTagIndexUiHooks({
        scheduleFeedSync: scheduleArtistMusicFeedSync,
        refreshProgress: refreshTagSearchSettingProgress,
        isProfileOwner: isCurrentFanProfileOwner,
        buildNativeRelease: buildFanTagSearchNativeRelease,
    });
    registerFeedRuntimeHooks({
        ensureCardController,
        queueAutoFetch,
        scheduleScan,
        suspendMutationObserver,
        resumeMutationObserver,
        updateAutoFetchDebugState,
        getStoryCardsFromRoots,
        isBcampxInternalMutationNode,
    });
    registerPlayerUiHooks({
        playOwnFanTrackAfterLoadingStream,
        playMergedTrackTitle,
        clearPlayerWishlistStateRetry,
        setFavoriteButtonState,
        syncFavoriteButtonState,
    });
    registerCardRenderHooks({
        renderReleaseData,
        findContentColumn,
    });
    const pageKind = getEnhancerPageKind();
    markDebugState("data-bcampx-page-kind", pageKind);

    if (tryHandleEmbeddedTrackActionHelper()) {
        markDebugState("data-bcampx-init-state", "helper");
        return;
    }

    if (isStandaloneSettingsDocument()) {
        markDebugState("data-bcampx-init-state", "standalone-settings");
        initializeStandaloneSettingsPage();
        return;
    }

    if (!isLikelyBandcampDocument()) {
        markDebugState("data-bcampx-init-state", "unsupported-page");
        return;
    }

    setupExtensionSettingsTrigger();
    setupGlobalPlaybackBridge();

    if (pageKind === "checkout" || isCheckoutPage()) {
        initializeCheckoutPage();
        return;
    }

    if (pageKind === "release") {
        initializeReleasePage();
        return;
    }

    if (STATE.initialized || !isFeedEnhancerPage()) {
        if (!isFeedEnhancerPage()) {
            void loadUserSettings();
            setupOwnedReleaseCollectionHandoff();
            void applyPendingOwnedReleaseCollectionSearch();
            setupReleasePageBuyAutofill();
            setupReleasePageKeyboardShortcuts();
        }
        if (STATE.initialized) {
            markDebugState("data-bcampx-init-state", "already-initialized");
        }
        return;
    }

    setupOwnedReleaseCollectionHandoff();
    void applyPendingOwnedReleaseCollectionSearch();
    setupReleasePageBuyAutofill();

    STATE.initialized = true;
    markDebugState("data-bcampx-init-state", "starting");
    void initializeFeedEnhancer()
        .then(() => markDebugState("data-bcampx-init-state", "ready"))
        .catch((error) => {
            markDebugState("data-bcampx-init-state", "error");
            markDebugState(
                "data-bcampx-init-error",
                cleanText(error && error.message ? error.message : "Unknown error.").slice(
                    0,
                    160,
                ),
            );
        });
}

function initializeCheckoutPage() {
    void loadUserSettings().then(() => {
        setupSharedAudio();
        setupPlayerMenuDismissal();
        setupPlayerKeyboardShortcuts();
        ensurePlayerShell();
    });
    setupCheckoutItemRemoval();
}

function initializeReleasePage() {
    void loadUserSettings();
    subscribeToUserSettingsChanges();
    setupOwnedReleaseCollectionHandoff();
    void applyPendingOwnedReleaseCollectionSearch();
    setupReleasePageBuyAutofill();
    setupReleasePageKeyboardShortcuts();
}

async function initializeFeedEnhancer() {
    await loadUserSettings();
    void recordSupportPromptActiveDay();
    setupSharedAudio();
    setupWaypointNavigation();
    setupNativePlaybackInterception();
    setupUnavailableReleaseLinkGuard();
    setupOwnedReleaseLinkVerification();
    setupFanCollectionSearchPrefetch();
    setupPlayerMenuDismissal();
    setupPlayerKeyboardShortcuts();
    injectStyles();
    try {
        await buildArtistMusicFeed();
    } catch (error) {
        // A feed build failure is contained here. The player shell, card
        // enhancement, and mutation observer must still initialize for the
        // rest of the page load; buildArtistMusicFeed already records
        // data-bcampx-label-feed-state="error" before rethrowing.
        markDebugState(
            "data-bcampx-label-feed-init-error",
            cleanText(
                error && error.message ? error.message : "Unknown error.",
            ).slice(0, 160),
        );
    }
    setupFanCollectionTabObserver();
    scheduleFanTagBackgroundFill();
    // Binding the search bridge does not depend on the feed rendering; a
    // search grid without results still accepts a tag query.
    setupFanTagSearch();
    ensurePlayerShell();
    setupIntersectionObserver();
    scanForCards();
    rearmArtistMusicFeedCardObservers(STATE.artistMusicFeedNode);
    scheduleArtistMusicFeedVisibleFetch(STATE.artistMusicFeedNode);
    setupMutationObserver();
}

function isStandaloneSettingsDocument() {
    return Boolean(
        document.documentElement &&
            document.documentElement.getAttribute(
                "data-bcampx-standalone-settings",
            ) === "true",
    );
}

function initializeStandaloneSettingsPage() {
    const host = getExternalHostApi();
    if (host && typeof host.subscribeOpenSettings === "function") {
        // Already viewing the standalone settings page; confirm handled so
        // clicking the toolbar icon again does not spawn duplicate tabs.
        host.subscribeOpenSettings(() => true);
    }

    void loadUserSettings()
        .catch(() => {})
        .finally(() => {
            openStandaloneSettingsFromExtension();
        });
}

function setupExtensionSettingsTrigger() {
    if (window.top !== window) {
        return;
    }

    const host = getExternalHostApi();
    if (!host || typeof host.subscribeOpenSettings !== "function") {
        return;
    }

    host.subscribeOpenSettings(() => {
        if (STATE.playerUi) {
            togglePlayerSettingsFromExtension();
            return true;
        }
        void loadUserSettings()
            .catch(() => {})
            .finally(() => {
                togglePlayerSettingsFromExtension();
            });
        return true;
    });
}

function setupGlobalPlaybackBridge() {
    if (coreState.globalBridgeInitialized) {
        return;
    }

    coreState.globalBridgeInitialized = true;
    document.addEventListener("play", handleDocumentAudioPlay, true);
    document.addEventListener(
        "click",
        handleArtistMusicNativeLoadMoreClick,
        true,
    );
    subscribeToPlaybackPauseRequests();
    // Only fall back to polling when no push subscription exists, and only
    // in the top frame: otherwise every EmbeddedPlayer iframe performs a
    // storage read every second for no benefit.
    if (!STATE.playbackPauseUnsubscribe && window.top === window) {
        coreState.playbackPauseMonitorTimer = window.setInterval(
            checkForPlaybackPauseRequest,
            PLAYBACK_PAUSE_POLL_MS,
        );
    }
}

export function ensureCardController(card, releaseUrl) {
    const existingController = getCardController(card);
    if (existingController) {
        return existingController;
    }

    if (!card || card.hasAttribute(ENHANCED_ATTR)) {
        return getCardController(card);
    }

    enhanceCard(card, releaseUrl, getCardReleaseRequestContext(card, releaseUrl));
    return getCardController(card);
}

function isLikelyBandcampDocument() {
    const hostname = String(window.location.hostname || "").toLowerCase();
    if (hostname === "bandcamp.com" || hostname.endsWith(".bandcamp.com")) {
        return true;
    }

    return Boolean(
        document.querySelector(
            [
                "[data-tralbum]",
                "[data-band]",
                "#pagedata",
                "#js-crumbs-data",
                "meta[property='og:site_name'][content*='Bandcamp']",
                "meta[property='og:url'][content*='.bandcamp.com/']",
            ].join(", "),
        ),
    );
}

function setupIntersectionObserver() {
    if (!("IntersectionObserver" in window) || !CONFIG.autoFetchOnVisible) {
        return;
    }

    STATE.observer = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                const card = entry.target;
                const controller = getCardController(card);
                if (!controller) {
                    return;
                }

                if (!entry.isIntersecting) {
                    if (
                        controller.autoFetchQueued &&
                        !controller.loading &&
                        !controller.loaded
                    ) {
                        dequeueOffscreenAutoFetch(controller);
                    }
                    return;
                }

                if (controller.loaded || controller.loading) {
                    STATE.observer.unobserve(card);
                    return;
                }

                if (!controller.autoFetchQueued) {
                    queueAutoFetch(controller, entry.boundingClientRect, {
                        cancelWhenOffscreen: true,
                    });
                }
            });
        },
        { rootMargin: CONFIG.observerRootMargin },
    );
}

function dequeueOffscreenAutoFetch(controller) {
    if (!controller || !STATE.autoFetchQueue.length) {
        return;
    }

    const index = STATE.autoFetchQueue.findIndex(
        (entry) =>
            entry &&
            entry.controller === controller &&
            entry.cancelWhenOffscreen === true,
    );
    if (index < 0) {
        return;
    }

    STATE.autoFetchQueue.splice(index, 1);
    controller.autoFetchQueued = false;
    clearReleaseShellLoadingState(controller);
    updateAutoFetchDebugState();
}

export function queueAutoFetch(
    controller,
    observedRect = null,
    options = {},
) {
    if (
        !controller ||
        controller.loaded ||
        controller.loading ||
        controller.autoFetchQueued ||
        isOwnFanTrackCard(controller.card)
    ) {
        return;
    }

    // Measure once before writing the loading state so the read never forces
    // a layout flush for the write that follows it. Storing the document Y
    // lets takeNearestAutoFetch compute live viewport distance in O(1) using
    // scrollY without touching getBoundingClientRect again.
    const docCenterY = getAutoFetchQueueDocCenterY(
        controller.card,
        observedRect,
    );

    controller.autoFetchQueued = true;
    applyReleaseShellLoadingState(controller);
    STATE.autoFetchQueue.push({
        controller,
        sequence: ++coreState.autoFetchSequence,
        docCenterY,
        cancelWhenOffscreen: options && options.cancelWhenOffscreen === true,
    });
    updateAutoFetchDebugState();
    scheduleAutoFetchQueueDrain();
}

function scheduleAutoFetchQueueDrain() {
    if (coreState.autoFetchDrainScheduled) {
        return;
    }

    coreState.autoFetchDrainScheduled = true;
    const run = () => {
        coreState.autoFetchDrainScheduled = false;
        drainAutoFetchQueue();
    };
    if (typeof window.queueMicrotask === "function") {
        window.queueMicrotask(run);
    } else {
        Promise.resolve().then(run);
    }
}

function drainAutoFetchQueue() {
    const pauseUntil = Number(STATE.releaseFetchCooldownUntil) || 0;
    if (pauseUntil > Date.now()) {
        if (!coreState.releaseFetchResumeTimer) {
            coreState.releaseFetchResumeTimer = window.setTimeout(() => {
                coreState.releaseFetchResumeTimer = 0;
                drainAutoFetchQueue();
            }, Math.min(60000, pauseUntil - Date.now()));
        }
        return;
    }

    while (
        coreState.activeAutoFetchCount < CONFIG.maxConcurrentAutoFetches &&
        STATE.autoFetchQueue.length
    ) {
        const next = takeNearestAutoFetch();
        const controller = next && next.controller;
        if (!controller) {
            continue;
        }

        controller.autoFetchQueued = false;
        updateAutoFetchDebugState();
        if (
            controller.loaded ||
            controller.loading ||
            !(controller.card instanceof Element) ||
            !controller.card.isConnected
        ) {
            continue;
        }

        if (STATE.observer) {
            STATE.observer.unobserve(controller.card);
        }

        coreState.activeAutoFetchCount += 1;
        coreState.peakAutoFetchCount = Math.max(
            coreState.peakAutoFetchCount,
            coreState.activeAutoFetchCount,
        );
        updateAutoFetchDebugState();
        Promise.resolve(controller.fetchAndRender({ auto: true }))
            .catch(() => {})
            .finally(() => {
                coreState.activeAutoFetchCount = Math.max(
                    0,
                    coreState.activeAutoFetchCount - 1,
                );
                updateAutoFetchDebugState();
                drainAutoFetchQueue();
            });
    }
}

function takeNearestAutoFetch() {
    let nearestIndex = 0;
    let nearestDistance = Infinity;
    let nearestSequence = Infinity;
    const viewportHeight =
        window.innerHeight || document.documentElement.clientHeight || 0;
    const viewportCenterY = (Number(window.scrollY) || 0) + viewportHeight / 2;

    STATE.autoFetchQueue.forEach((entry, index) => {
        const distance =
            entry && Number.isFinite(entry.docCenterY)
                ? Math.abs(entry.docCenterY - viewportCenterY)
                : Infinity;
        const sequence = Number(entry && entry.sequence) || 0;
        if (
            distance < nearestDistance ||
            (distance === nearestDistance && sequence < nearestSequence)
        ) {
            nearestIndex = index;
            nearestDistance = distance;
            nearestSequence = sequence;
        }
    });

    return STATE.autoFetchQueue.splice(nearestIndex, 1)[0] || null;
}

// Capture the card's document-space vertical center once at enqueue time.
// Dequeueing compares that against scrollY + viewportHeight/2, keeping live
// viewport priority after scrolling while avoiding O(queue^2) layout reads.
function getAutoFetchQueueDocCenterY(card, observedRect = null) {
    if (!(card instanceof Element) || !card.isConnected) {
        return Infinity;
    }

    const rect =
        observedRect && typeof observedRect.top === "number"
            ? observedRect
            : card.getBoundingClientRect();
    return (Number(window.scrollY) || 0) + rect.top + rect.height / 2;
}

export function updateAutoFetchDebugState() {
    markDebugState(
        "data-bcampx-auto-fetch-active-count",
        String(coreState.activeAutoFetchCount),
    );
    markDebugState(
        "data-bcampx-auto-fetch-queue-count",
        String(STATE.autoFetchQueue.length),
    );
    markDebugState(
        "data-bcampx-auto-fetch-peak-count",
        String(coreState.peakAutoFetchCount),
    );
    markDebugState(
        "data-bcampx-auto-fetch-limit",
        String(CONFIG.maxConcurrentAutoFetches),
    );
}

const MUTATION_OBSERVER_OPTIONS = {
    attributes: true,
    attributeFilter: [
        "data-item-json",
        "data-playerdata",
        "data-itemid",
        "data-tralbumid",
        "data-tralbumtype",
        "data-title",
        "href",
    ],
    childList: true,
    subtree: true,
};

export function suspendMutationObserver() {
    if (coreState.mutationObserver) {
        coreState.mutationObserver.disconnect();
    }
}

export function resumeMutationObserver() {
    if (coreState.mutationObserver && document.body) {
        coreState.mutationObserver.observe(
            document.body,
            MUTATION_OBSERVER_OPTIONS,
        );
    }
}

function mutationTouchesOwnedLink(mutation) {
    if (!mutation) {
        return false;
    }
    const target = mutation.target;
    if (
        target instanceof Element &&
        (target.matches(".you-own-this-link") ||
            target.closest(".you-own-this-link"))
    ) {
        return true;
    }
    const nodes = [
        ...Array.from(mutation.addedNodes || []),
        ...Array.from(mutation.removedNodes || []),
    ];
    return nodes.some(
        (node) =>
            node instanceof Element &&
            (node.matches(".you-own-this-link") ||
                Boolean(node.querySelector(".you-own-this-link"))),
    );
}

function setupMutationObserver() {
    if (!("MutationObserver" in window) || !document.body) {
        return;
    }

    coreState.mutationObserver = new MutationObserver((mutations) => {
        let shouldFullScan = false;
        let shouldInvalidateMemo = false;
        let shouldSyncReleaseGridFeed = false;

        mutations.forEach((mutation) => {
            if (mutationTouchesOwnedLink(mutation)) {
                STATE.ownedLinkCacheDirty = true;
            }
            if (mutation.type === "attributes") {
                const target = mutation.target;
                if (
                    !(target instanceof Element) ||
                    isBcampxInternalMutationNode(target)
                ) {
                    return;
                }

                markFanCollectionGridDirtyFromMutation(mutation);
                if (hasArtistMusicSourceGridMutationNode(target)) {
                    shouldSyncReleaseGridFeed = true;
                    shouldInvalidateMemo = true;
                    return;
                }
                if (hasPotentialReleaseSignal(target)) {
                    shouldInvalidateMemo = true;
                    const story = getStoryRoot(target);
                    if (story) {
                        scheduleScan(story);
                        return;
                    }
                    shouldFullScan = true;
                    return;
                }

                const story = getStoryRoot(target);
                if (story) {
                    shouldInvalidateMemo = true;
                    scheduleScan(story);
                }
                return;
            }

            let touchedExternalGridNode = false;
            Array.from(mutation.addedNodes || []).forEach((node) => {
                if (!(node instanceof Element)) {
                    return;
                }

                // Check ownership before the grid-dirty test: a foreign
                // control injected into the grid (Batchcamp's checkboxes)
                // must not schedule a feed re-sync on every injection.
                if (isBcampxInternalMutationNode(node)) {
                    return;
                }

                if (hasArtistMusicSourceGridMutationNode(node)) {
                    touchedExternalGridNode = true;
                    shouldSyncReleaseGridFeed = true;
                    shouldInvalidateMemo = true;
                    return;
                }

                if (node.matches(FEED_CARD_ROOT_SELECTOR)) {
                    shouldInvalidateMemo = true;
                    scheduleScan(node);
                    return;
                }

                const nestedStories = node.querySelectorAll
                    ? node.querySelectorAll(FEED_CARD_ROOT_SELECTOR)
                    : [];
                if (nestedStories.length) {
                    shouldInvalidateMemo = true;
                    nestedStories.forEach((story) => scheduleScan(story));
                    return;
                }

                if (hasPotentialReleaseSignal(node)) {
                    shouldInvalidateMemo = true;
                    const story = getStoryRoot(node);
                    if (story) {
                        scheduleScan(story);
                        return;
                    }
                    shouldFullScan = true;
                }
            });

            if (
                touchedExternalGridNode ||
                (mutation.removedNodes && mutation.removedNodes.length > 0)
            ) {
                markFanCollectionGridDirtyFromMutation(mutation);
            }
        });

        if (shouldInvalidateMemo) {
            invalidateNodeMemoCache();
        }

        if (shouldSyncReleaseGridFeed) {
            scheduleArtistMusicFeedSync();
        }

        if (
            isCurrentFanCollectionPage() &&
            mutations.some(hasFanCollectionContextMutation)
        ) {
            setupFanCollectionTabObserver();
            scheduleFanCollectionFeedContextSync();
        }

        if (shouldFullScan) {
            scheduleScan();
        }
    });

    coreState.mutationObserver.observe(
        document.body,
        MUTATION_OBSERVER_OPTIONS,
    );
}

function hasArtistMusicSourceGridMutationNode(node) {
    if (!(node instanceof Element) || !STATE.artistMusicFeedBuilt) {
        return false;
    }

    const sourceGrid = STATE.artistMusicSourceGridNode;
    if (
        sourceGrid &&
        (sourceGrid === node ||
            sourceGrid.contains(node) ||
            (node.contains && node.contains(sourceGrid)))
    ) {
        return true;
    }

    return false;
}

export function scheduleScan(root = null) {
    if (root instanceof Element) {
        const roots = getScanRootsForElement(root);
        if (roots.length) {
            roots.forEach((scanRoot) => {
                coreState.pendingScanRoots.add(scanRoot);
            });
        } else {
            coreState.pendingFullScan = true;
        }
    } else {
        coreState.pendingFullScan = true;
    }

    window.clearTimeout(coreState.scanTimer);
    coreState.scanTimer = window.setTimeout(
        scanForCards,
        CONFIG.scanDebounceMs,
    );
}

function getScanRootsForElement(root) {
    if (!(root instanceof Element)) {
        return [];
    }

    const story = getStoryRoot(root);
    if (story instanceof Element) {
        return [story];
    }

    if (!root.querySelectorAll) {
        return [];
    }

    return Array.from(root.querySelectorAll(FEED_CARD_ROOT_SELECTOR));
}

export function isBcampxInternalMutationNode(node) {
    if (!(node instanceof Element)) {
        return false;
    }

    if (
        node.matches(".bcampx-label-feed") ||
        node.closest(".bcampx-label-feed")
    ) {
        return true;
    }

    if (
        node.matches(FEED_CARD_ROOT_SELECTOR) ||
        node.querySelector(FEED_CARD_ROOT_SELECTOR)
    ) {
        return false;
    }

    return Boolean(
        node.matches(INTERNAL_MUTATION_SELECTOR) ||
            node.closest(INTERNAL_MUTATION_SELECTOR),
    );
}

function scanForCards() {
    incrementDebugCounter("data-bcampx-scan-count");
    const roots = getScanRoots();
    const cards = getStoryCardsFromRoots(roots);
    const scannableCards = [];

    cards.forEach((card) => {
        const classification = classifyStoryCard(card);
        if (classification === "enhance") {
            scannableCards.push(card);
        }
    });

    enhanceScannableCards(scannableCards);
    mergeAdjacentTrackPurchaseCards(
        roots.includes(document)
            ? cards
            : expandCardsWithPrecedingSiblingsForMerge(cards),
    );
}

function expandCardsWithPrecedingSiblingsForMerge(cards) {
    if (!Array.isArray(cards) || !cards.length) {
        return cards;
    }

    const cardSet = new Set(cards);
    const expanded = [];
    const emitted = new Set();

    for (const card of cards) {
        let prev = card.previousElementSibling;
        while (
            prev instanceof Element &&
            prev.getAttribute(MERGED_CHILD_ATTR) === "true"
        ) {
            prev = prev.previousElementSibling;
        }
        if (
            prev instanceof Element &&
            prev.matches(FEED_CARD_ROOT_SELECTOR) &&
            !cardSet.has(prev) &&
            !emitted.has(prev)
        ) {
            emitted.add(prev);
            expanded.push(prev);
        }
        if (!emitted.has(card)) {
            emitted.add(card);
            expanded.push(card);
        }
    }

    return expanded;
}

function classifyStoryCard(card) {
    if (!(card instanceof Element)) {
        return "ignore";
    }

    // Already enhanced cards do not need the eligibility heuristics again;
    // a full scan otherwise re-runs them for every card in the feed.
    if (card.getAttribute(ENHANCED_ATTR) === "true") {
        return "skip";
    }

    maybeResetRetryableSkippedCard(card);

    if (isAlsoBoughtRecommendationCard(card)) {
        markStoryCardSkipped(card, {
            cleanup: true,
            reason: "also-bought",
        });
        return "skip";
    }

    if (card.closest(EXCLUDED_SECTION_SELECTOR) || !looksLikeFeedCard(card)) {
        return "ignore";
    }

    if (isMalformedFeedCard(card)) {
        markStoryCardSkipped(card, {
            reason: "malformed",
            retryable: true,
        });
        return "skip";
    }

    if (isFullDiscographyCard(card)) {
        markStoryCardSkipped(card, {
            reason: "full-discography",
        });
        return "skip";
    }

    return "enhance";
}

function markStoryCardSkipped(card, options = {}) {
    if (!(card instanceof Element)) {
        return;
    }

    if (options.cleanup) {
        cleanupEnhancedCard(card);
    }

    card.setAttribute(ENHANCED_ATTR, "skipped");
    if (options.reason) {
        card.setAttribute(SKIP_REASON_ATTR, cleanText(options.reason));
    } else {
        card.removeAttribute(SKIP_REASON_ATTR);
    }
    if (options.retryable) {
        card.setAttribute(RETRYABLE_SKIP_ATTR, "true");
    } else {
        card.removeAttribute(RETRYABLE_SKIP_ATTR);
    }
}

function maybeResetRetryableSkippedCard(card) {
    if (!isRetryableSkippedCard(card)) {
        return false;
    }

    if (cleanText(card.getAttribute(SKIP_REASON_ATTR)) !== "malformed") {
        return false;
    }

    if (
        isMalformedFeedCard(card) ||
        isFullDiscographyCard(card) ||
        isAlsoBoughtRecommendationCard(card)
    ) {
        return false;
    }

    clearStoryCardSkipState(card);
    clearNodeMemoDeep(card);
    markDebugState("data-bcampx-last-retry", "malformed-card-recovered");
    return true;
}

function isRetryableSkippedCard(card) {
    return Boolean(
        card instanceof Element &&
            card.getAttribute(ENHANCED_ATTR) === "skipped" &&
            card.getAttribute(RETRYABLE_SKIP_ATTR) === "true",
    );
}

function clearStoryCardSkipState(card) {
    if (!(card instanceof Element)) {
        return;
    }

    if (card.getAttribute(ENHANCED_ATTR) === "skipped") {
        card.removeAttribute(ENHANCED_ATTR);
    }
    card.removeAttribute(SKIP_REASON_ATTR);
    card.removeAttribute(RETRYABLE_SKIP_ATTR);
}

function cleanupEnhancedCard(card) {
    if (!(card instanceof Element)) {
        return;
    }

    card.querySelectorAll(".bcampx").forEach((node) => {
        node.remove();
    });

    card
        .querySelectorAll(`[${HIDDEN_SUPPORTED_ATTR}="true"]`)
        .forEach((node) => {
            node.hidden = false;
            node.removeAttribute(HIDDEN_SUPPORTED_ATTR);
        });

    card.classList.remove("bcampx--supported-card");
    restoreCardBuyLink(card);
    setCardController(card, null);
}

function restoreCardBuyLink(card) {
    if (!(card instanceof Element)) {
        return;
    }

    card.querySelectorAll("a").forEach((link) => {
        if (typeof link.__bcampxBuyClickHandler === "function") {
            link.removeEventListener("click", link.__bcampxBuyClickHandler);
            delete link.__bcampxBuyClickHandler;
        }

        if (typeof link.__bcampxBuyOriginalText === "string") {
            link.textContent = link.__bcampxBuyOriginalText;
            delete link.__bcampxBuyOriginalText;
        }
    });
}

function hasPotentialReleaseSignal(node) {
    if (!(node instanceof Element)) {
        return false;
    }

    if (node.matches('[data-item-json], a[href*="/album/"], a[href*="/track/"]')) {
        return true;
    }

    return Boolean(
        node.querySelector &&
            node.querySelector(
                '[data-item-json], a[href*="/album/"], a[href*="/track/"]',
            ),
    );
}

function getScanRoots() {
    const roots = [];

    if (coreState.pendingFullScan || !coreState.pendingScanRoots.size) {
        roots.push(document);
    } else {
        coreState.pendingScanRoots.forEach((root) => {
            if (root instanceof Element && document.contains(root)) {
                roots.push(root);
            }
        });
    }

    coreState.pendingScanRoots.clear();
    coreState.pendingFullScan = false;
    return roots.length ? roots : [document];
}

export function getStoryCardsFromRoots(roots) {
    const seen = new Set();
    const cards = [];

    roots
        .flatMap((root) =>
            getMatchingRootOrDescendants(root, FEED_CARD_ROOT_SELECTOR),
        )
        .forEach((candidate) => {
            const card = candidate;
            if (!(card instanceof Element) || seen.has(card)) {
                return;
            }

            const parentCard = card.parentElement
                ? card.parentElement.closest(FEED_CARD_ROOT_SELECTOR)
                : null;
            if (parentCard && seen.has(parentCard)) {
                return;
            }

            seen.add(card);
            cards.push(card);
        });

    return cards;
}

function enhanceScannableCards(cards) {
    cards.forEach((card) => {
        incrementDebugCounter("data-bcampx-card-root-count");

        if (card.hasAttribute(ENHANCED_ATTR)) {
            return;
        }

        const releaseContext = getCardReleaseRequestContext(card);
        const releaseUrl = releaseContext.releaseUrl;
        incrementDebugCounter("data-bcampx-release-link-count");
        if (!releaseUrl) {
            markDebugState("data-bcampx-last-skip", "missing-release-url");
            return;
        }

        incrementDebugCounter("data-bcampx-fan-activity-link-count");
        enhanceCard(card, releaseUrl, releaseContext);
    });
}

function enhanceCard(card, releaseUrl, releaseRequestContext = null) {
    incrementDebugCounter("data-bcampx-enhance-attempt-count");
    const fullDiscography = isFullDiscographyCard(card);
    const alsoBought = isAlsoBoughtRecommendationCard(card);
    if (fullDiscography || alsoBought) {
        markDebugState("data-bcampx-last-skip", "enhance-guard");
        markStoryCardSkipped(card, {
            reason: fullDiscography ? "full-discography" : "also-bought",
        });
        return;
    }

    card.setAttribute(ENHANCED_ATTR, "true");
    card.removeAttribute(SKIP_REASON_ATTR);
    card.removeAttribute(RETRYABLE_SKIP_ATTR);

    const meta = el("div", { className: "bcampx__meta", hidden: true });
    const text = el("span", {
        className: "bcampx__summary-text",
        text: LOADING_EXTRA_CONTEXT_TEXT,
    });
    const toggle = el("button", {
        type: "button",
        className: "bcampx__toggle",
        text: "More",
        hidden: true,
    });
    const shell = el("section", "bcampx", meta, el("div", "bcampx__summary", text, toggle));
    mountEnhancementShell(card, shell);

    const controller = {
        loaded: false,
        loading: false,
        loadingPromise: null,
        autoFetchQueued: false,
        expanded: false,
        data: null,
        refreshPromise: null,
        // Whether a release-page request (or the page-unavailable skip)
        // has run for this card. Own collection track cards render from
        // native data and never request their page automatically, so
        // "loaded" alone cannot answer "was this release checked?".
        releaseChecked: false,
        card,
        shellNode: shell,
        metaNode: meta,
        textNode: text,
        toggleNode: toggle,
        releaseUrl,
        releaseRequestContext:
            releaseRequestContext ||
            getCardReleaseRequestContext(card, releaseUrl),
        fetchAndRender: (options = {}) => {
            // Keep a handle on the in-flight task. Callers that arrive
            // while the first metadata request is running can wait for it
            // instead of seeing "loading" with no data and giving up.
            const task = fetchAndRender(
                controller,
                releaseUrl,
                shell,
                meta,
                text,
                toggle,
                options,
            );
            controller.loadingPromise = task;
            const clear = () => {
                if (controller.loadingPromise === task) {
                    controller.loadingPromise = null;
                }
            };
            task.then(clear, clear);
            return task;
        },
        toggle: () => toggleDetails(controller, shell, toggle),
    };

    setCardController(card, controller);
    renderArtistMusicCardInitialData(
        card,
        controller,
        shell,
        meta,
        text,
        toggle,
        releaseUrl,
    );
    incrementDebugCounter("data-bcampx-enhanced-count");

    toggle.addEventListener("click", () => {
        if (controller.loading) {
            return;
        }

        controller.toggle();
    });

    if (STATE.observer && !card.hasAttribute(OBSERVED_ATTR)) {
        card.setAttribute(OBSERVED_ATTR, "true");
        STATE.observer.observe(card);
    }
}

function injectStyles() {
    const style = document.createElement("style");
    style.textContent = ENHANCEMENT_CSS;
    document.head.appendChild(style);
}


