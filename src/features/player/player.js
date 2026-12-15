import {
    findFeaturedTrackForCard,
    getCardPrimaryReleaseUrl,
    getCardReleaseRequestContext,
    getCollectionGridFeaturedPreview,
    getStoryRoot,
    isAlsoBoughtRecommendationCard,
    isMalformedFeedCard,
} from "../feed/card-dom.js";
import {
    createTrackData,
    getReleaseData,
    htmlToDocument,
    normalizeReleaseData,
    parseJsonAttribute,
    parseTralbumData,
    requestHtml,
} from "../../data/release-data.js";
import {
    getFanCollectionSearchItem,
    isOwnFanTrackCard,
    isOwnedDigitalPrice,
    scheduleFanCollectionFeedContextSync,
} from "../feed/artist-music-feed.js";
import { isFullDiscographyCard } from "../feed/card-merge.js";
import {
    createPlayerSettingsMenu,
    openStandalonePlayerSettingsMenu,
    refreshSettingsViewportState,
    refreshTagSearchSettingProgress,
    setupPlayerMenuDismissal,
    syncPlayerSettingsMenu,
    togglePlayerSettingsMenu,
} from "./player-settings.js";
import {
    createPlayerShortcutKeydownHandler,
    seekAudioElement,
    toggleAudioMute,
} from "./player-shortcuts.js";
import {
    computeCardScrollTargetY,
    computeTrackRowScrollTargetY,
    createAutoFollowTracker,
    doesCardNeedScroll,
    getMaxScrollY,
    isRectVisibleInSafeViewport,
    measureSafeViewport,
} from "./player-viewport.js";
import {
    bindAudioVolumePersistence,
    loadPersistedPlayerVolume,
    subscribeToPlayerVolumeChanges,
} from "./player-volume.js";
import {
    applyPlayerFavoriteState,
    ensureRemotePlayerWishlistState,
    getPlayerFavoriteState,
    registerPlayerWishlistContext,
    syncFavoriteButtonState,
    toggleActiveWishlist,
} from "./player-wishlist.js";
import {
    createSupportPromptBanner,
    hideSupportPromptBanner,
    recordSupportPromptPlayback,
    subscribeToSupportPromptChanges,
} from "./support-prompt.js";
import { isUnavailableReleaseResult, markReleasePageUnavailable } from "../release/release-page.js";
import {
    appendToDocument,
    canRunTrackActionHelper,
    recordTrackActionDiagnostic,
    requestTrackActionViaHelper,
    scheduleNextFrame,
    setTrackActionButtonPending,
} from "../release/track-actions.js";
import {
    CONFIG,
    EXCLUDED_SECTION_SELECTOR,
    FEED_CARD_ROOT_SELECTOR,
    MERGED_CHILD_ATTR,
    PLAYBACK_PAUSE_REQUEST_KEY,
    PLAYBACK_PAUSE_STALE_MS,
    PLAYER_SHELL_CSS,
    PLAYER_WISHLIST_STATE_RETRY_MS,
    STATE,
} from "../../state.js";
import { createPlayerIcon } from "../../ui/player-icons.js";
import {
    el,
    getCardArtUrl,
    getNodeMemo,
    markDebugState,
    setAttributeIfChanged,
    setBooleanPropertyIfChanged,
    setTextContentIfChanged,
    toggleClassIfChanged,
} from "../../utils/dom.js";
import { FEED_RUNTIME_HOOKS, PLAYER_UI_HOOKS } from "../../utils/hooks.js";
import {
    getExternalHostApi,
    hasExtensionHostPermission,
    isWebExtensionHost,
} from "../../utils/host-bridge.js";
import {
    getCardController,
    isArtistMusicPage,
    isFanCollectionPage,
    isFeedEnhancerPage,
    resolveFanIdFromPageState,
    subscribeToUserSettingsChanges,
} from "../../utils/page.js";
import { resolveEffectivePlayerStyle } from "../../utils/player-appearance.js";
import { getPrimaryShortcutLabel } from "../../utils/shortcuts.js";
import { storageGet, storageSet } from "../../utils/storage.js";
import { cleanText } from "../../utils/text-format.js";
import { isCustomDomainReleaseUrl, normalizeReleaseUrl } from "../../utils/url.js";

const playerState = {
    sharedAudio: null,
    pageAudio: null,
    activeTrackButton: null,
    activeTrackCard: null,
    activeTrackFanGridNode: null,
    waypointNode: null,
    activeTrack: null,
    activeTrackIndex: -1,
    activeTrackList: [],
    activeReleaseData: null,
    activeCardArtUrl: "",
    activePlaybackScope: "",
    coverPlaybackStateNode: null,
    collectionCoverStateObserver: null,
    collectionCoverStateObserverTimer: 0,
    playbackIntent: 0,
    collectionGridCardsCache: null,
    storyCardsCache: null,
    collectionPointerGesture: null,
    uiSyncFrame: 0,
    pendingUiSyncCardArtUrl: "",
    tabId: `bcampx-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    lastPlaybackStartedAt: 0,
    lastHandledPlaybackPauseRequestAt: 0,
    collectionPointerReleaseUrl: "",
    collectionPointerHandledAt: 0,
    keyboardShortcutsInitialized: false,
    lastTabKeyAt: 0,
    audioFocusedByKeyboard: false,
    audioBlurTimer: 0,
    shellResizeObserver: null,
    viewportResizeBound: false,
    viewportResizeFrame: 0,
    lastSupportPromptStreamUrl: "",
};

const autoFollowTracker = createAutoFollowTracker();
const FRESH_STREAM_RECOVERY_SKIP_MS = 60 * 1000;
const MAX_ATTEMPTED_STREAM_RECOVERIES = 100;
const attemptedStreamRecoveries = new Set();

export { refreshTagSearchSettingProgress, setupPlayerMenuDismissal };

// Shared audio, playback routing, the bottom player shell, media session
// integration and the waypoint controls. Extracted from the core bundle and
// injected into the same IIFE.

export function setupSharedAudio() {
    if (playerState.sharedAudio) {
        return;
    }

    playerState.pageAudio =
        document.querySelector("body > audio") ||
        document.querySelector("audio") ||
        null;
    playerState.sharedAudio = document.createElement("audio");
    playerState.sharedAudio.preload = "metadata";
    playerState.sharedAudio.controls = true;
    addAudioEventListeners(playerState.sharedAudio, [
        "pause",
        "play",
        "ended",
    ], syncActiveTrackButton);
    playerState.sharedAudio.addEventListener("ended", handleSharedAudioEnded);
    playerState.sharedAudio.addEventListener("play", () => {
        announcePlaybackStart("feed-preview");
        const streamUrl =
            (playerState.sharedAudio &&
                (playerState.sharedAudio.currentSrc ||
                    playerState.sharedAudio.src)) ||
            "";
        const isNewTrack = Boolean(
            streamUrl && streamUrl !== playerState.lastSupportPromptStreamUrl,
        );
        if (isNewTrack) {
            playerState.lastSupportPromptStreamUrl = streamUrl;
        }
        void recordSupportPromptPlayback({ incrementPlay: isNewTrack });
    });
    addAudioEventListeners(playerState.sharedAudio, [
        "play",
        "pause",
        "ended",
        "loadedmetadata",
        "durationchange",
        "seeked",
        "ratechange",
    ], syncMediaSessionState);
    bindAudioVolumePersistence(playerState.sharedAudio);
    void loadPersistedPlayerVolume();
    subscribeToPlayerVolumeChanges();
    playerState.sharedAudio.addEventListener("focus", handleSharedAudioFocus);
    playerState.sharedAudio.addEventListener("blur", handleSharedAudioBlur);
    addAudioEventListeners(
        playerState.sharedAudio,
        ["seeking", "seeked", "play", "pause", "volumechange", "ratechange"],
        scheduleSharedAudioBlur,
    );
    setupMediaSession();
}

function handleSharedAudioFocus() {
    playerState.audioFocusedByKeyboard =
        Date.now() - playerState.lastTabKeyAt < 250;
}

function handleSharedAudioBlur() {
    playerState.audioFocusedByKeyboard = false;
}

// Chrome's native <audio controls> keeps focus inside its user-agent Shadow DOM
// after clicking or scrubbing the timeline, which swallows subsequent page-level
// keyboard shortcuts. Release pointer-triggered focus once media interactions
// settle, while keeping Tab-initiated keyboard focus intact.
function scheduleSharedAudioBlur() {
    if (playerState.audioFocusedByKeyboard) {
        return;
    }

    if (playerState.audioBlurTimer) {
        window.clearTimeout(playerState.audioBlurTimer);
    }

    playerState.audioBlurTimer = window.setTimeout(() => {
        playerState.audioBlurTimer = 0;
        releaseSharedAudioFocus();
    }, 0);
}

function releaseSharedAudioFocus() {
    if (playerState.audioFocusedByKeyboard) {
        return;
    }

    const audio = playerState.sharedAudio;
    const host = STATE.playerHost;
    const shadowRoot = STATE.playerUi && STATE.playerUi.shadowRoot;
    const audioHasFocus =
        (shadowRoot && shadowRoot.activeElement === audio) ||
        (host &&
            document.activeElement === host &&
            (!shadowRoot ||
                !shadowRoot.activeElement ||
                shadowRoot.activeElement === audio)) ||
        document.activeElement === audio;
    if (!audioHasFocus) {
        return;
    }

    if (audio && typeof audio.blur === "function") {
        audio.blur();
    }
    if (
        host &&
        document.activeElement === host &&
        typeof host.blur === "function"
    ) {
        host.blur();
    }
}

function addAudioEventListeners(audio, eventNames, handler) {
    if (
        !(audio instanceof HTMLAudioElement) ||
        !Array.isArray(eventNames) ||
        typeof handler !== "function"
    ) {
        return;
    }

    eventNames.forEach((eventName) => {
        audio.addEventListener(eventName, handler);
    });
}

export function handleDocumentAudioPlay(event) {
    const audio = event.target;
    if (!(audio instanceof HTMLAudioElement)) {
        return;
    }

    if (audio === playerState.sharedAudio) {
        return;
    }

    // A native player took over. Any release request we started is now an
    // older intent and must not pull the audio back when it resolves.
    beginPlaybackIntent();

    // A native play was started. The old code paused the page's own audio
    // here, so a preview link could look like it never started. Let the
    // native player win and stop our shared audio instead.
    if (playerState.sharedAudio && !playerState.sharedAudio.paused) {
        playerState.sharedAudio.pause();
        clearActiveTrackButton();
        scheduleUiSync();
    }

    if (isFeedEnhancerPage() && audio === playerState.pageAudio) {
        return;
    }

    announcePlaybackStart("bandcamp-native");
}

function handleSharedAudioEnded() {
    window.setTimeout(() => {
        void continuePlaybackAfterTrackEnd();
    }, 0);
}

function announcePlaybackStart(kind) {
    const startedAt = Date.now();
    playerState.lastPlaybackStartedAt = startedAt;
    void storageSet(PLAYBACK_PAUSE_REQUEST_KEY, {
        tabId: playerState.tabId,
        kind: kind || "bandcamp-native",
        pageUrl: window.location.href,
        ts: startedAt,
        nonce: Math.random().toString(36).slice(2, 10),
    });
}

export function subscribeToPlaybackPauseRequests() {
    const host = getExternalHostApi();
    if (
        host &&
        typeof host.subscribeStorageKey === "function"
    ) {
        STATE.playbackPauseUnsubscribe = host.subscribeStorageKey(
            PLAYBACK_PAUSE_REQUEST_KEY,
            handlePlaybackPauseRequest,
        );
        return;
    }

    try {
        if (typeof GM_addValueChangeListener === "function") {
            const listenerId = GM_addValueChangeListener(
                PLAYBACK_PAUSE_REQUEST_KEY,
                (_key, _oldValue, newValue, remote) => {
                    if (remote !== false) {
                        handlePlaybackPauseRequest(newValue);
                    }
                },
            );
            STATE.playbackPauseUnsubscribe = () => {
                if (typeof GM_removeValueChangeListener === "function") {
                    GM_removeValueChangeListener(listenerId);
                }
            };
        }
    } catch (_error) {}
}

export async function checkForPlaybackPauseRequest() {
    const request = await storageGet(PLAYBACK_PAUSE_REQUEST_KEY, null);
    handlePlaybackPauseRequest(request);
}

function handlePlaybackPauseRequest(request) {
    if (!request || typeof request !== "object") {
        return;
    }

    if (!request.tabId || request.tabId === playerState.tabId) {
        return;
    }

    const requestTs = Number(request.ts) || 0;
    if (!requestTs) {
        return;
    }

    if (requestTs <= playerState.lastHandledPlaybackPauseRequestAt) {
        return;
    }

    if (Date.now() - requestTs > PLAYBACK_PAUSE_STALE_MS) {
        return;
    }

    playerState.lastHandledPlaybackPauseRequestAt = requestTs;
    if (
        playerState.lastPlaybackStartedAt &&
        requestTs < playerState.lastPlaybackStartedAt
    ) {
        return;
    }

    pauseLocalPlayback();
}

function pauseLocalPlayback() {
    // Another page started playing: invalidate this page's pending release
    // loads so they cannot resume audio here afterwards.
    beginPlaybackIntent();
    const activeAudios = getLocalActiveAudios();
    activeAudios.forEach((audio) => {
        if (typeof audio.pause === "function") {
            audio.pause();
        }
    });

    clearActiveTrackButton();
    syncPlayerShell();
}

function getLocalActiveAudios() {
    const audios = [];

    if (playerState.sharedAudio && !playerState.sharedAudio.paused) {
        audios.push(playerState.sharedAudio);
    }

    document.querySelectorAll("audio").forEach((audio) => {
        if (!(audio instanceof HTMLAudioElement) || audio.paused) {
            return;
        }

        if (!audios.includes(audio)) {
            audios.push(audio);
        }
    });

    return audios;
}

export function setupNativePlaybackInterception() {
    window.addEventListener(
        "pointerdown",
        handleCollectionGridPointerDown,
        true,
    );
    window.addEventListener(
        "pointermove",
        handleCollectionGridPointerMove,
        { capture: true, passive: true },
    );
    // Some collection layouts start Bandcamp's player on pointerup, which
    // runs before our click handler. Decide there whether the gesture was
    // a tap or a scroll, then keep the event away from the native player.
    window.addEventListener(
        "pointerup",
        handleCollectionGridPointerUp,
        true,
    );
    window.addEventListener(
        "pointercancel",
        handleCollectionGridPointerCancel,
        true,
    );
    window.addEventListener(
        "click",
        handleNativePlaybackTriggerClick,
        true,
    );
    markDebugState("data-bcampx-native-playback-listener", "ready");
}

function samePointerGesture(event) {
    const gesture = playerState.collectionPointerGesture;
    if (!gesture) {
        return null;
    }
    if (
        gesture.pointerId !== undefined &&
        gesture.pointerId !== null &&
        event.pointerId !== undefined &&
        event.pointerId !== null &&
        gesture.pointerId !== event.pointerId
    ) {
        return null;
    }
    return gesture;
}

function handleCollectionGridPointerDown(event) {
    // Do not start audio on pointerdown: a touch scroll begins on the
    // artwork too, and loading a preview the user never asked for wastes
    // network, decoding and battery. Arm the gesture and decide on
    // pointerup instead.
    if (event.button !== 0) {
        return;
    }

    const trigger = findNativePlaybackTrigger(event.target);
    const card = findCollectionGridCard(trigger);
    if (!card || isFullDiscographyCard(card)) {
        return;
    }

    const releaseUrl = getCardPrimaryReleaseUrl(card);
    if (!releaseUrl) {
        if (isFanCollectionPage()) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === "function") {
                event.stopImmediatePropagation();
            }
        }
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
    }

    playerState.collectionPointerGesture = {
        pointerId: event.pointerId,
        card,
        trigger,
        releaseUrl,
        x: event.clientX,
        y: event.clientY,
        at: Date.now(),
        cancelled: false,
    };
    markDebugState(
        "data-bcampx-collection-playback-state",
        "pointer-armed",
    );
}

function handleCollectionGridPointerMove(event) {
    const gesture = samePointerGesture(event);
    if (!gesture || gesture.cancelled) {
        return;
    }

    const distance = Math.hypot(
        Number(event.clientX) - gesture.x,
        Number(event.clientY) - gesture.y,
    );
    if (distance > 10) {
        gesture.cancelled = true;
    }
}

function handleCollectionGridPointerUp(event) {
    const gesture = samePointerGesture(event);
    if (!gesture) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
    }

    playerState.collectionPointerGesture = null;
    if (gesture.cancelled || Date.now() - gesture.at > 1200) {
        return;
    }

    playerState.collectionPointerReleaseUrl = normalizeReleaseUrl(
        gesture.releaseUrl,
    );
    playerState.collectionPointerHandledAt = Date.now();
    markDebugState(
        "data-bcampx-collection-playback-state",
        "pointer-triggered",
    );
    void playCollectionGridTrigger(
        gesture.card,
        gesture.trigger,
        gesture.releaseUrl,
    );
}

function handleCollectionGridPointerCancel(event) {
    if (samePointerGesture(event)) {
        playerState.collectionPointerGesture = null;
    }
}

function handleNativePlaybackTriggerClick(event) {
    const trigger = findNativePlaybackTrigger(event.target);
    if (!trigger) {
        return;
    }

    const collectionCard = findCollectionGridCard(trigger);
    const card = collectionCard || findPlaybackCard(trigger);
    if (
        !card ||
        isFullDiscographyCard(card) ||
        isMalformedFeedCard(card) ||
        card.closest("#sidebar")
    ) {
        return;
    }

    const releaseUrl = getCardPrimaryReleaseUrl(card);
    if (!releaseUrl) {
        if (collectionCard && isFanCollectionPage()) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === "function") {
                event.stopImmediatePropagation();
            }
            void playCollectionItemFromSearch(collectionCard, trigger);
        }
        return;
    }

    if (
        collectionCard &&
        normalizeReleaseUrl(releaseUrl) ===
            playerState.collectionPointerReleaseUrl &&
        Date.now() - playerState.collectionPointerHandledAt < 1000
    ) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") {
            event.stopImmediatePropagation();
        }
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
    }

    if (collectionCard) {
        markDebugState("data-bcampx-collection-playback-state", "triggered");
        void playCollectionGridTrigger(collectionCard, trigger, releaseUrl);
        return;
    }

    playNativeCardTrigger(card, trigger, releaseUrl);
}

function findNativePlaybackTrigger(node) {
    if (!node || typeof node.closest !== "function") {
        return null;
    }

    return node.closest(
        [
            ".track_play_auxiliary",
            ".tralbum-art-container",
            ".track_play_time",
            ".item_link_play",
            "[data-play]",
        ].join(", "),
    );
}

function findCollectionGridCard(node) {
    if (!node || typeof node.closest !== "function") {
        return null;
    }

    // Collection layouts differ (and are changing): the play control can
    // sit in a list row as well as inside .collection-grid. Match the item
    // itself so a missing container class cannot hand playback back to
    // Bandcamp's own player.
    const card = node.closest(".collection-item-container");
    return card instanceof Element ? card : null;
}

// Every new playback choice takes the next intent number. Any asynchronous
// work that started earlier compares its captured number before it touches
// the shared audio, so a slow release request can never override a choice
// the user made after it.
export function beginPlaybackIntent() {
    playerState.playbackIntent = (Number(playerState.playbackIntent) || 0) + 1;
    return playerState.playbackIntent;
}

export function isPlaybackIntentCurrent(intent) {
    if (intent === undefined || intent === null) {
        return true;
    }
    return intent === playerState.playbackIntent;
}

// Toggling pause/play is only meaningful while the player still owns the
// data behind the current stream. Recovery paths clear that data on
// purpose, so the next click must load a fresh stream instead of
// re-toggling the one that just failed.
function hasPlayableActiveContext() {
    return Boolean(
        playerState.activeTrack &&
            playerState.activeTrack.streamUrl &&
            playerState.activeReleaseData,
    );
}

// Collection search results carry the release URL and tracklist in their
// API response even when the release page itself has been hidden. Play the
// featured track in the shared player instead of letting Bandcamp's own
// player start.
async function playCollectionItemFromSearch(card, trigger) {
    const itemId =
        Number(
            card.getAttribute("data-itemid") ||
                card.getAttribute("data-tralbumid"),
        ) || 0;
    if (!itemId) {
        return false;
    }

    const intent = beginPlaybackIntent();
    markDebugState(
        "data-bcampx-collection-playback-state",
        "search-resolving",
    );

    let entry = null;
    try {
        entry = await getFanCollectionSearchItem(itemId);
    } catch (_error) {
        entry = null;
    }
    if (!entry || !isPlaybackIntentCurrent(intent)) {
        markDebugState(
            "data-bcampx-collection-playback-state",
            entry ? "search-superseded" : "search-missing",
        );
        return false;
    }

    const item = entry.item || {};
    const releaseUrl = normalizeReleaseUrl(item.item_url || "");
    const tracks = (entry.tracks || [])
        .map((entryTrack) =>
            createTrackData(
                entryTrack.title,
                entryTrack.id,
                entryTrack.file && entryTrack.file["mp3-128"],
                entryTrack.duration,
                "",
            ),
        )
        .filter(Boolean);
    if (!tracks.length) {
        return false;
    }

    const featuredId =
        cleanText(card.getAttribute("data-trackid")) ||
        cleanText(item.featured_track);
    const featured =
        tracks.find(
            (track) => String(track.trackId) === String(featuredId),
        ) || tracks[0];
    if (!featured || !featured.streamUrl) {
        return false;
    }

    const data = normalizeReleaseData({
        url: releaseUrl,
        title: item.item_title || "",
        artist: item.band_name || "",
        artUrl: item.item_art_url || "",
        tracks,
    });

    // is_private marks the collection copy of a hidden release: its page
    // is not reachable, so the card must not link into it.
    if (item.is_private) {
        markReleasePageUnavailable(card, releaseUrl);
    }

    markDebugState(
        "data-bcampx-collection-playback-state",
        "search-preview-playing",
    );
    playTrackForCard(card, trigger, featured, data, releaseUrl, {
        playbackScope: "collection-grid",
        trackList: tracks,
        intent,
    });
    observeCollectionCoverState();
    return true;
}

async function playCollectionGridTrigger(card, trigger, releaseUrl) {
    const intent = beginPlaybackIntent();
    if (
        isActiveReleaseForCard(releaseUrl) &&
        playerState.activePlaybackScope === "collection-grid" &&
        hasPlayableActiveContext()
    ) {
        toggleActiveReleasePlayback(card);
        return;
    }

    try {
        const preview = getCollectionGridFeaturedPreview(card);
        if (preview) {
            markDebugState(
                "data-bcampx-collection-playback-state",
                "preview-playing",
            );
            playTrackForCard(
                card,
                null,
                preview.track,
                preview.data,
                releaseUrl,
                {
                    playbackScope: "collection-grid",
                    trackList: [preview.track],
                    intent,
                    onPlayError: () =>
                        retryCollectionGridPlaybackWithoutPreview(
                            card,
                            trigger,
                            releaseUrl,
                            preview.track && preview.track.streamUrl,
                            intent,
                        ),
                },
            );
            observeCollectionCoverState();
            return;
        }

        markDebugState("data-bcampx-collection-playback-state", "fetching");
        const audio = ensureSharedAudio();
        if (audio && !audio.paused) {
            audio.pause();
        }
        playerState.activePlaybackScope = "collection-grid";
        setActiveTrackCard(card);
        syncCoverPlaybackState();
        observeCollectionCoverState();
        const data = await getAvailableOrFetchReleaseDataForCard(
            card,
            releaseUrl,
        );
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }
        const track = findFeaturedTrackForCard(card, trigger, data);
        if (!track || !track.streamUrl) {
            markDebugState(
                "data-bcampx-collection-playback-state",
                "missing-featured-track",
            );
            return;
        }

        markDebugState("data-bcampx-collection-playback-state", "playing");
        playTrackForCard(card, null, track, data, releaseUrl, {
            playbackScope: "collection-grid",
            trackList: [track],
            intent,
        });
        observeCollectionCoverState();
    } catch (_error) {
        markDebugState("data-bcampx-collection-playback-state", "error");
    }
}

async function retryCollectionGridPlaybackWithoutPreview(
    card,
    trigger,
    releaseUrl,
    failedStreamUrl,
    intent,
) {
    if (!isPlaybackIntentCurrent(intent)) {
        return;
    }

    const memo = getNodeMemo(card);
    if (memo) {
        memo.collectionGridFeaturedPreview = null;
    }

    // Clearing the node memo is not enough: the same object was already
    // copied into the player state, and the card controller may hold it
    // too. Both would serve the failed stream URL straight back to the
    // retry without asking the release page for a new one.
    forgetCachedReleaseStreams(card, releaseUrl, failedStreamUrl);

    let data = null;
    try {
        // Ask for a genuinely fresh page: the cached snapshot still carries
        // the URL that just failed.
        const result = await getReleaseData({
            ...getCardReleaseRequestContext(card, releaseUrl),
            forceFreshTracks: true,
        });
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }
        let finalResult = result;
        if (
            result &&
            result.refreshingTracks &&
            result.refreshPromise
        ) {
            const refreshed = await result.refreshPromise;
            finalResult = refreshed || result;
            data = (refreshed && refreshed.data) || result.data;
        } else {
            data = result && result.data;
        }
        if (isUnavailableReleaseResult(finalResult)) {
            markReleasePageUnavailable(card, releaseUrl);
        }
    } catch (_error) {
        return;
    }

    if (!data || !Array.isArray(data.tracks) || !data.tracks.length) {
        return;
    }
    const track =
        findFeaturedTrackForCard(card, trigger, data) ||
        findFirstPlayableTrack(data);
    // A refresh that returns the same dead URL again must not loop.
    if (
        !track ||
        !track.streamUrl ||
        (failedStreamUrl && track.streamUrl === failedStreamUrl)
    ) {
        return;
    }

    playTrackForCard(card, null, track, data, releaseUrl, {
        playbackScope: "collection-grid",
        trackList: [track],
        intent,
        recoveryAttempted: true,
        forceReload: true,
    });
    observeCollectionCoverState();
}

export function isSameAudioStream(audio, streamUrl, options = {}) {
    if (!audio || !streamUrl || options.forceReload || audio.error) {
        return false;
    }

    const activeReleaseUrl = normalizeReleaseUrl(
        options.activeReleaseUrl || "",
    );
    const targetReleaseUrl = normalizeReleaseUrl(options.releaseUrl || "");
    if (
        activeReleaseUrl &&
        targetReleaseUrl &&
        activeReleaseUrl !== targetReleaseUrl
    ) {
        return false;
    }

    const activeTrackId = cleanText(options.activeTrackId);
    const targetTrackId = cleanText(options.trackId);
    if (activeTrackId && targetTrackId && activeTrackId !== targetTrackId) {
        return false;
    }

    const currentSrc = cleanText(audio.currentSrc);
    if (currentSrc === streamUrl) {
        return true;
    }

    const attrSrc =
        typeof audio.getAttribute === "function"
            ? cleanText(audio.getAttribute("src"))
            : "";
    if (attrSrc === streamUrl) {
        return true;
    }

    return cleanText(audio.src) === streamUrl;
}

export function shouldAttemptExpiredStreamRecovery(
    data,
    streamUrl,
    options = {},
    now = Date.now(),
) {
    if (!streamUrl || options.recoveryAttempted === true) {
        return false;
    }
    if (attemptedStreamRecoveries.has(streamUrl)) {
        return false;
    }

    const normalizedReleaseUrl = normalizeReleaseUrl(
        options.releaseUrl || (data && data.url) || "",
    );
    if (
        normalizedReleaseUrl &&
        STATE.unavailableReleaseUrls instanceof Set &&
        STATE.unavailableReleaseUrls.has(normalizedReleaseUrl)
    ) {
        return false;
    }

    const fetchedAt = Number(data && data.fetchedAt) || 0;
    if (fetchedAt > 0 && now - fetchedAt < FRESH_STREAM_RECOVERY_SKIP_MS) {
        return false;
    }

    return true;
}

function recordAttemptedStreamRecovery(streamUrl) {
    if (!streamUrl) {
        return;
    }
    if (attemptedStreamRecoveries.size >= MAX_ATTEMPTED_STREAM_RECOVERIES) {
        const oldest = attemptedStreamRecoveries.values().next().value;
        if (oldest !== undefined) {
            attemptedStreamRecoveries.delete(oldest);
        }
    }
    attemptedStreamRecoveries.add(streamUrl);
}

function findRefreshedTrackMatch(data, oldTrack, card, playbackScope) {
    const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
    if (!tracks.length) {
        return null;
    }

    const oldTrackId = cleanText(oldTrack && oldTrack.trackId);
    if (oldTrackId) {
        const byId = tracks.find(
            (candidate) =>
                candidate &&
                candidate.streamUrl &&
                cleanText(candidate.trackId) === oldTrackId,
        );
        if (byId) {
            return byId;
        }
    }

    const oldTitle = cleanText(oldTrack && oldTrack.title);
    if (oldTitle) {
        const byTitle = findPlayableTrackByTitle(data, oldTitle);
        if (byTitle) {
            return byTitle;
        }
    }

    if (playbackScope === "collection-grid" && card) {
        const featured = findFeaturedTrackForCard(card, null, data);
        if (featured && featured.streamUrl) {
            return featured;
        }
    }

    return findFirstPlayableTrack(data);
}

function syncRefreshedTrackButtons(
    card,
    triggerButton,
    freshData,
    failedStreamUrl,
    freshTrack,
) {
    if (
        triggerButton &&
        triggerButton.isConnected &&
        triggerButton.dataset &&
        freshTrack &&
        freshTrack.streamUrl
    ) {
        triggerButton.dataset.streamUrl = freshTrack.streamUrl;
        if (freshTrack.trackId) {
            triggerButton.dataset.trackId = freshTrack.trackId;
        }
    }

    if (!(card instanceof Element) || !card.isConnected) {
        return;
    }

    const tracks =
        freshData && Array.isArray(freshData.tracks) ? freshData.tracks : [];
    if (!tracks.length) {
        return;
    }

    const byTrackId = new Map();
    const byTitle = new Map();
    tracks.forEach((entry) => {
        if (!entry || !entry.streamUrl) {
            return;
        }
        const trackId = cleanText(entry.trackId);
        if (trackId && !byTrackId.has(trackId)) {
            byTrackId.set(trackId, entry);
        }
        const normalizedTitle = cleanText(entry.title).toLowerCase();
        if (normalizedTitle && !byTitle.has(normalizedTitle)) {
            byTitle.set(normalizedTitle, entry);
        }
    });

    card.querySelectorAll(
        ".bcampx__track-link, .bcampx__merge-track-button",
    ).forEach((button) => {
        if (!button || !button.dataset) {
            return;
        }
        const matched =
            (button.dataset.trackId &&
                byTrackId.get(cleanText(button.dataset.trackId))) ||
            byTitle.get(cleanText(button.textContent).toLowerCase()) ||
            (button.dataset.streamUrl === failedStreamUrl ? freshTrack : null);
        if (matched && matched.streamUrl) {
            button.dataset.streamUrl = matched.streamUrl;
        }
    });
}

async function recoverExpiredTrackPlayback({
    card,
    triggerButton,
    track,
    releaseUrl,
    playbackScope,
    intent,
}) {
    if (!isPlaybackIntentCurrent(intent)) {
        return;
    }

    const targetReleaseUrl = normalizeReleaseUrl(
        releaseUrl || STATE.activeReleaseUrl || "",
    );
    const failedStreamUrl = (track && track.streamUrl) || "";
    if (!targetReleaseUrl || !failedStreamUrl) {
        return;
    }

    recordAttemptedStreamRecovery(failedStreamUrl);

    if (playbackScope === "collection-grid" && card instanceof Element) {
        const memo = getNodeMemo(card);
        if (memo) {
            memo.collectionGridFeaturedPreview = null;
        }
    }

    forgetCachedReleaseStreams(card, targetReleaseUrl, failedStreamUrl);

    let freshData = null;
    try {
        const requestContext =
            card instanceof Element
                ? getCardReleaseRequestContext(card, targetReleaseUrl)
                : { releaseUrl: targetReleaseUrl };
        const result = await getReleaseData({
            ...requestContext,
            forceFreshTracks: true,
        });
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }

        let finalResult = result;
        if (result && result.refreshingTracks && result.refreshPromise) {
            const refreshed = await result.refreshPromise;
            if (!isPlaybackIntentCurrent(intent)) {
                return;
            }
            finalResult = refreshed || result;
            freshData = (refreshed && refreshed.data) || result.data;
        } else {
            freshData = result && result.data;
        }

        if (isUnavailableReleaseResult(finalResult)) {
            if (card instanceof Element) {
                markReleasePageUnavailable(card, targetReleaseUrl);
            }
            return;
        }
    } catch (_error) {
        return;
    }

    if (
        !freshData ||
        !Array.isArray(freshData.tracks) ||
        !freshData.tracks.length
    ) {
        return;
    }

    const freshTrack = findRefreshedTrackMatch(
        freshData,
        track,
        card,
        playbackScope,
    );
    if (
        !freshTrack ||
        !freshTrack.streamUrl ||
        freshTrack.streamUrl === failedStreamUrl
    ) {
        return;
    }

    const controller = card instanceof Element ? getCardController(card) : null;
    if (controller) {
        controller.data = freshData;
        controller.loaded = true;
    }
    syncRefreshedTrackButtons(
        card,
        triggerButton,
        freshData,
        failedStreamUrl,
        freshTrack,
    );

    const activeTrigger =
        triggerButton && triggerButton.isConnected ? triggerButton : null;
    playTrackForCard(card, activeTrigger, freshTrack, freshData, targetReleaseUrl, {
        playbackScope: playbackScope || "",
        ...(playbackScope === "collection-grid"
            ? { trackList: [freshTrack] }
            : {}),
        intent,
        recoveryAttempted: true,
        forceReload: true,
    });
    if (playbackScope === "collection-grid") {
        observeCollectionCoverState();
    }
}

function handleAudioPlayFailure(error, context = {}) {
    // A pause, a source change or a newer choice aborts the pending
    // play(); that is a cancellation, not a broken stream, so it must
    // not run the recovery path of the track we just left.
    if (error && error.name === "AbortError") {
        return;
    }
    if (!isPlaybackIntentCurrent(context.intent)) {
        return;
    }

    clearActiveTrackButton();

    if (typeof context.onPlayError === "function") {
        void Promise.resolve(context.onPlayError()).catch(() => {});
        return;
    }

    if (error && error.name === "NotAllowedError") {
        return;
    }

    const streamUrl =
        (context.track && context.track.streamUrl) || "";
    if (
        shouldAttemptExpiredStreamRecovery(context.data, streamUrl, {
            recoveryAttempted: context.recoveryAttempted === true,
            releaseUrl: context.releaseUrl,
        })
    ) {
        void recoverExpiredTrackPlayback({
            card: context.card || null,
            triggerButton: context.triggerButton || null,
            track: context.track,
            releaseUrl: context.releaseUrl,
            playbackScope: context.playbackScope || "",
            intent: context.intent,
        });
    }
}

function forgetCachedReleaseStreams(card, releaseUrl, streamUrl) {
    if (!streamUrl) {
        return;
    }

    const carrier = (data) =>
        Boolean(
            data &&
                Array.isArray(data.tracks) &&
                data.tracks.some(
                    (track) => track && track.streamUrl === streamUrl,
                ),
        );

    const controller = getCardController(card);
    if (controller && carrier(controller.data)) {
        controller.data = null;
        controller.loaded = false;
    }

    if (
        carrier(playerState.activeReleaseData) &&
        isActiveReleaseForCard(releaseUrl)
    ) {
        // Keep the shell showing the release, but stop handing the failed
        // list to the recovery path.
        playerState.activeReleaseData = null;
        playerState.activeTrackList = [];
        playerState.activeTrackIndex = -1;
    }
}

async function playNativeCardTrigger(card, trigger, releaseUrl) {
    const controller = FEED_RUNTIME_HOOKS.ensureCardController(card, releaseUrl);
    if (!controller) {
        return;
    }

    const intent = beginPlaybackIntent();

    if (
        isActiveReleaseForCard(releaseUrl) &&
        hasPlayableActiveContext()
    ) {
        toggleActiveReleasePlayback(card);
        return;
    }

    const hasTracks = Boolean(
        controller.data &&
            Array.isArray(controller.data.tracks) &&
            controller.data.tracks.length,
    );
    if (!hasTracks) {
        if (isOwnFanTrackCard(card)) {
            // Own collection tracks never auto-fetch. Nothing to play yet.
            return;
        }
        try {
            // A metadata load may already be in flight: wait for that one
            // instead of reading the still-empty controller and dropping
            // the click. Only start a new load when nothing is running.
            const task =
                (controller.loading && controller.loadingPromise) ||
                controller.fetchAndRender({ auto: false });
            await task;
        } catch (_error) {
            return;
        }
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }
    }

    let data = controller.data;
    let track = findFeaturedTrackForCard(card, trigger, data);
    if (
        (!track || !track.streamUrl) &&
        controller.refreshPromise
    ) {
        // The card is showing a cached snapshot whose stream URLs were
        // cleared for the refresh. Wait for that refresh instead of
        // dropping a click that landed in the window.
        try {
            await controller.refreshPromise;
        } catch (_error) {
            // Fall through with whatever the controller still holds.
        }
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }
        data = controller.data;
        track = findFeaturedTrackForCard(card, trigger, data);
    }

    if (!track || !track.streamUrl) {
        if (isOwnFanTrackCard(card)) {
            const fallbackTrack =
                data &&
                Array.isArray(data.tracks) &&
                data.tracks[0];
            if (fallbackTrack) {
                await PLAYER_UI_HOOKS.playOwnFanTrackAfterLoadingStream(
                    trigger,
                    fallbackTrack,
                    data,
                    releaseUrl,
                    card,
                );
            }
        }
        return;
    }

    playTrackForCard(card, trigger, track, data, releaseUrl, { intent });
}

function isActiveReleaseForCard(releaseUrl) {
    const normalizedTarget = normalizeReleaseUrl(releaseUrl);
    const normalizedActive = normalizeReleaseUrl(
        STATE.activeReleaseUrl || "",
    );
    return Boolean(
        normalizedTarget &&
        normalizedActive &&
        normalizedTarget === normalizedActive,
    );
}

function toggleActiveReleasePlayback(card) {
    const audio = ensureSharedAudio();
    if (!audio || !playerState.activeTrack || !playerState.activeTrack.streamUrl) {
        return;
    }

    // Pausing (or resuming) is a playback choice of its own: a release
    // request that is still in flight must not start playing afterwards.
    const intent = beginPlaybackIntent();

    const cardArtUrl = getActiveCardArtUrl(card);
    setActiveTrackCard(card);

    if (cardArtUrl) {
        playerState.activeCardArtUrl = cardArtUrl;
    }

    if (!audio.paused) {
        audio.pause();
        scheduleUiSync(cardArtUrl);
        return;
    }

    pauseBandcampPageAudio();
    syncActiveTrackUi(cardArtUrl);
    const activeTrack = playerState.activeTrack;
    const activeData = playerState.activeReleaseData;
    const activeReleaseUrl = STATE.activeReleaseUrl || "";
    const activeScope = playerState.activePlaybackScope || "";
    audio.play().catch((error) => {
        handleAudioPlayFailure(error, {
            card,
            triggerButton: playerState.activeTrackButton,
            track: activeTrack,
            data: activeData,
            releaseUrl: activeReleaseUrl,
            playbackScope: activeScope,
            intent,
        });
    });
}


function createPlayerButton({
    text = "",
    className = "",
    iconName = "",
    ariaLabel = "",
    ariaPressed = "",
    ariaHaspopup = "",
    title = "",
    keepFocusOnClick = false,
    onClick = null,
}) {
    const attrs = {};
    if (ariaLabel) attrs["aria-label"] = ariaLabel;
    if (ariaPressed) attrs["aria-pressed"] = ariaPressed;
    if (ariaHaspopup) attrs["aria-haspopup"] = ariaHaspopup;
    if (title) attrs.title = title;

    const button = el(
        "button",
        {
            type: "button",
            className: className || "bcampx-player-button",
            text: iconName ? undefined : text,
            attrs,
            on:
                typeof onClick === "function"
                    ? {
                          click: (event) => {
                              if (
                                  !keepFocusOnClick &&
                                  event &&
                                  event.detail > 0 &&
                                  typeof button.blur === "function"
                              ) {
                                  button.blur();
                              }
                              return onClick(event);
                          },
                      }
                    : null,
        },
        iconName && createPlayerIcon(iconName),
    );
    return button;
}

export function playSharedTrack(button, track, data, releaseUrl) {
    const card = findPlaybackCard(button);
    let resolvedTrack = track;
    let resolvedData = data;
    const controller = card instanceof Element ? getCardController(card) : null;
    const controllerData = controller && controller.data;
    if (
        controllerData &&
        controllerData !== data &&
        Number(controllerData.fetchedAt || 0) > Number(data && data.fetchedAt || 0) &&
        Array.isArray(controllerData.tracks) &&
        controllerData.tracks.length
    ) {
        const refreshedTrack = findRefreshedTrackMatch(
            controllerData,
            track,
            card,
            "",
        );
        if (refreshedTrack && refreshedTrack.streamUrl) {
            resolvedTrack = refreshedTrack;
            resolvedData = controllerData;
            if (button && button.dataset) {
                button.dataset.streamUrl = refreshedTrack.streamUrl;
            }
        }
    }

    playTrackForCard(
        card,
        button,
        resolvedTrack,
        resolvedData,
        releaseUrl,
    );
}

export async function playMergedTrackTitle(card, trackTitle, button) {
    if (!card || !trackTitle || !button) {
        return;
    }

    const intent = beginPlaybackIntent();
    // Each merged purchase keeps its own source release. The card's primary
    // URL only covers the first of them; a title bought on a different
    // release page cannot be found there.
    const releaseUrl =
        getMergedTrackSourceUrl(card, trackTitle) ||
        getCardPrimaryReleaseUrl(card);
    if (!releaseUrl) {
        return;
    }

    button.disabled = true;
    try {
        const availableData = getAvailableReleaseDataForCard(
            card,
            releaseUrl,
        );
        const data =
            availableData ||
            (await getReleaseData(
                getCardReleaseRequestContext(card, releaseUrl),
            )).data;
        if (!isPlaybackIntentCurrent(intent)) {
            return;
        }
        const track = findPlayableTrackByTitle(data, trackTitle);
        if (!track || !track.streamUrl) {
            return;
        }

        button.dataset.streamUrl = track.streamUrl || "";
        button.dataset.trackId = track.trackId || "";
        playTrackForCard(card, button, track, data, releaseUrl, { intent });
    } finally {
        button.disabled = false;
    }
}

function getMergedTrackSourceUrl(card, trackTitle) {
    const mergeState = card && card.__bcampxMergeState;
    const normalizedTitle = cleanText(trackTitle).toLowerCase();
    if (!mergeState || !normalizedTitle) {
        return "";
    }
    const sources = Array.isArray(mergeState.sources)
        ? mergeState.sources
        : [];
    const match = sources.find(
        (entry) =>
            entry &&
            cleanText(entry.title).toLowerCase() === normalizedTitle &&
            entry.releaseUrl,
    );
    return match ? normalizeReleaseUrl(match.releaseUrl) : "";
}

function getAvailableReleaseDataForCard(card, releaseUrl) {
    const controller = getCardController(card);
    const controllerData = controller && controller.data;
    if (
        controllerData &&
        Array.isArray(controllerData.tracks) &&
        controllerData.tracks.length
    ) {
        return controllerData;
    }

    const normalizedTarget = normalizeReleaseUrl(releaseUrl);
    const normalizedActive = normalizeReleaseUrl(
        STATE.activeReleaseUrl || "",
    );
    if (
        playerState.activeReleaseData &&
        normalizedTarget &&
        normalizedActive &&
        normalizedTarget === normalizedActive &&
        Array.isArray(playerState.activeReleaseData.tracks) &&
        playerState.activeReleaseData.tracks.length
    ) {
        return playerState.activeReleaseData;
    }

    return null;
}

export function findPlayableTrackByTitle(data, trackTitle) {
    const normalizedTarget = cleanText(trackTitle).toLowerCase();
    const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
    if (!normalizedTarget || !tracks.length) {
        return null;
    }

    const exactMatch = tracks.find(
        (track) =>
            cleanText(track && track.title).toLowerCase() ===
                normalizedTarget && track.streamUrl,
    );
    if (exactMatch) {
        return exactMatch;
    }

    const inclusiveMatch = tracks.find((track) => {
        const normalizedTitle = cleanText(
            track && track.title,
        ).toLowerCase();
        return (
            normalizedTitle &&
            (normalizedTitle.includes(normalizedTarget) ||
                normalizedTarget.includes(normalizedTitle)) &&
            track.streamUrl
        );
    });
    if (inclusiveMatch) {
        return inclusiveMatch;
    }

    return null;
}


export function playTrackForCard(
    card,
    triggerButton,
    track,
    data,
    releaseUrl,
    options = {},
) {
    if (!track || !track.streamUrl) {
        return;
    }

    // A caller that crossed an await passes the intent it captured. If a
    // newer choice has happened since, this result is stale: the audio and
    // the player state belong to that newer choice.
    if (!isPlaybackIntentCurrent(options.intent)) {
        return;
    }

    const audio = ensureSharedAudio();
    if (!audio) {
        return;
    }

    const playbackIntent =
        options.intent === undefined || options.intent === null
            ? beginPlaybackIntent()
            : options.intent;

    const sameTrack = isSameAudioStream(audio, track.streamUrl, {
        forceReload: options.forceReload,
        releaseUrl,
        activeReleaseUrl: STATE.activeReleaseUrl,
        trackId: track.trackId,
        activeTrackId: playerState.activeTrack && playerState.activeTrack.trackId,
    });
    if (sameTrack && !audio.paused) {
        audio.pause();
        clearActiveTrackButton();
        return;
    }

    if (!sameTrack) {
        audio.src = track.streamUrl;
    }

    pauseBandcampPageAudio();
    const cardArtUrl = getCardArtUrl(card);
    if (
        triggerButton &&
        triggerButton.classList &&
        (triggerButton.classList.contains("bcampx__track-link") ||
            triggerButton.classList.contains("bcampx__merge-track-button"))
    ) {
        setActiveTrackButton(triggerButton);
    } else {
        clearActiveTrackButton();
    }
    setActiveTrackContext(
        track,
        data,
        releaseUrl,
        card,
        cardArtUrl,
        options,
    );
    syncActiveTrackUi(cardArtUrl);
    announcePlaybackStart("feed-preview");
    audio.play().catch((error) => {
        handleAudioPlayFailure(error, {
            card,
            triggerButton,
            track,
            data,
            releaseUrl,
            playbackScope: options.playbackScope || "",
            intent: playbackIntent,
            recoveryAttempted: options.recoveryAttempted === true,
            onPlayError: options.onPlayError,
        });
    });
}

function ensureSharedAudio() {
    if (playerState.sharedAudio) {
        return playerState.sharedAudio;
    }

    setupSharedAudio();
    return playerState.sharedAudio;
}

function setActiveTrackButton(button) {
    clearActiveTrackButton();
    playerState.activeTrackButton = button;
    playerState.activeTrackButton.classList.add("bcampx__track-link--active");
}

function clearActiveTrackButton() {
    if (playerState.activeTrackButton) {
        playerState.activeTrackButton.classList.remove(
            "bcampx__track-link--active",
        );
        playerState.activeTrackButton = null;
    }
}

function syncActiveTrackButton() {
    const audio = ensureSharedAudio();
    if (!audio || audio.paused) {
        clearActiveTrackButton();
    }

    scheduleUiSync();
}

function isWaypointVisible(waypoint) {
    if (!(waypoint instanceof Element) || waypoint.hidden) {
        return false;
    }

    if (typeof window.getComputedStyle === "function") {
        const style = window.getComputedStyle(waypoint);
        if (style && style.display === "none") {
            return false;
        }
    }

    return true;
}

function syncWaypointNowPlaying(track, data, cardArtUrl) {
    const waypoint = document.querySelector("#track_play_waypoint");
    if (!waypoint || !isWaypointVisible(waypoint)) {
        return;
    }

    setupWaypointNavigation();
    waypoint.classList.add("done", "activated");

    const image = waypoint.querySelector("img");
    const artUrl = cardArtUrl || (data && data.artUrl) || "";
    if (image && artUrl && image.getAttribute("src") !== artUrl) {
        image.src = artUrl;
    }

    const nowLabel = waypoint.querySelector(".waypoint-header-now");
    if (nowLabel) {
        setTextContentIfChanged(nowLabel, "now playing");
    }

    const title = waypoint.querySelector(".waypoint-item-title");
    if (title) {
        // The recovery path clears the release data while it looks for a
        // fresh stream, so the label must not assume it is still there.
        setTextContentIfChanged(
            title,
            (track && track.title) || (data && data.title) || "",
        );
    }

    const artist = waypoint.querySelector(".waypoint-artist-title");
    if (artist) {
        setTextContentIfChanged(
            artist,
            data && data.artist ? `by ${data.artist}` : "",
        );
    }

    updateWaypointPlayPauseButton();
}

export function setupWaypointNavigation() {
    const waypoint = document.querySelector("#track_play_waypoint");
    if (!waypoint || playerState.waypointNode === waypoint) {
        return;
    }

    ensureWaypointPlayPauseButton(waypoint);
    waypoint.addEventListener("click", handleWaypointClick, true);
    playerState.waypointNode = waypoint;
}

function handleWaypointClick(event) {
    if (
        event.target &&
        event.target.closest &&
        event.target.closest(".bcampx__waypoint-toggle")
    ) {
        return;
    }

    const activeCard = getConnectedActiveTrackCard();
    if (!activeCard) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    scrollCardIntoView(activeCard, playerState.activeTrack);
}

function setActiveTrackCard(card) {
    if (!card || !document.contains(card)) {
        playerState.activeTrackCard = null;
        scheduleUiSync();
        return;
    }

    playerState.activeTrackCard = card;
    scheduleUiSync();
}

function getActiveCardArtUrl(card) {
    return getCardArtUrl(card) || playerState.activeCardArtUrl || "";
}

function syncActiveTrackUi(cardArtUrl) {
    scheduleUiSync(cardArtUrl);
}

function observeCollectionCoverState() {
    stopObservingCollectionCoverState();

    const card = getConnectedActiveTrackCard();
    const stateNode = findCoverPlaybackStateNodeForCard(card);
    if (
        playerState.activePlaybackScope !== "collection-grid" ||
        !stateNode ||
        typeof MutationObserver !== "function"
    ) {
        return;
    }

    const observer = new MutationObserver(() => {
        const audio = ensureSharedAudio();
        const expectedClass = audio && audio.paused ? "paused" : "playing";
        if (
            playerState.coverPlaybackStateNode === stateNode &&
            !stateNode.classList.contains(expectedClass)
        ) {
            syncCoverPlaybackState();
        }
    });
    observer.observe(stateNode, {
        attributes: true,
        attributeFilter: ["class"],
    });
    playerState.collectionCoverStateObserver = observer;
    playerState.collectionCoverStateObserverTimer = window.setTimeout(
        stopObservingCollectionCoverState,
        2200,
    );
}

function stopObservingCollectionCoverState() {
    if (playerState.collectionCoverStateObserver) {
        playerState.collectionCoverStateObserver.disconnect();
        playerState.collectionCoverStateObserver = null;
    }
    window.clearTimeout(playerState.collectionCoverStateObserverTimer);
    playerState.collectionCoverStateObserverTimer = 0;
}

function getConnectedActiveTrackCard() {
    if (playerState.activeTrackCard && document.contains(playerState.activeTrackCard)) {
        return playerState.activeTrackCard;
    }

    // A feed sync (including the tag-index progress refreshes) may replace
    // the card that was playing; re-resolve it by release URL so the player
    // keeps its favourite state and cover instead of going blank.
    const replacement = findActiveTrackCardByRelease();
    if (replacement) {
        playerState.activeTrackCard = replacement;
        return replacement;
    }

    return null;
}

function syncCoverPlaybackState() {
    const card = getConnectedActiveTrackCard();
    if (!card) {
        clearCoverPlaybackStateNode();
        return;
    }

    const stateNode = findCoverPlaybackStateNodeForCard(card);
    if (!stateNode) {
        clearCoverPlaybackStateNode();
        return;
    }

    const audio = ensureSharedAudio();
    if (!audio) {
        clearCoverPlaybackStateNode();
        return;
    }

    if (
        playerState.coverPlaybackStateNode &&
        playerState.coverPlaybackStateNode !== stateNode
    ) {
        playerState.coverPlaybackStateNode.classList.remove("playing", "paused");
    }

    playerState.coverPlaybackStateNode = stateNode;
    const activeClass = audio.paused ? "paused" : "playing";
    toggleClassIfChanged(stateNode, "paused", activeClass === "paused");
    toggleClassIfChanged(stateNode, "playing", activeClass === "playing");
}

function clearCoverPlaybackStateNode() {
    if (!playerState.coverPlaybackStateNode) {
        return;
    }

    playerState.coverPlaybackStateNode.classList.remove("playing", "paused");
    playerState.coverPlaybackStateNode = null;
}

function findCoverPlaybackStateNodeForCard(card) {
    if (!card || typeof card.closest !== "function") {
        return null;
    }

    return (
        card.querySelector(".collection-item-container") ||
        card.closest(".collection-item-container") ||
        card.querySelector("li.collection-item-container") ||
        card.closest("li.collection-item-container") ||
        card.querySelector(".story-innards") ||
        card.closest(".story-innards") ||
        card.querySelector(".story") ||
        card.closest(".story") ||
        card
    );
}

function setActiveTrackContext(
    track,
    data,
    releaseUrl,
    card,
    cardArtUrl,
    options = {},
) {
    playerState.activeTrack = track || null;
    playerState.activeReleaseData = data || null;
    STATE.activeReleaseUrl = releaseUrl || "";
    playerState.activeTrackCard = card || null;
    playerState.activeTrackFanGridNode =
        (card && typeof card.closest === "function"
            ? card.closest("#grids > .grid")
            : null) ||
        (STATE.artistMusicSourceGridNode &&
        typeof STATE.artistMusicSourceGridNode.closest === "function"
            ? STATE.artistMusicSourceGridNode.closest(
                  "#grids > .grid",
              )
            : null) ||
        null;
    playerState.activeCardArtUrl = cardArtUrl || playerState.activeCardArtUrl || "";
    playerState.activePlaybackScope = cleanText(options.playbackScope);

    const tracks =
        Array.isArray(options.trackList)
            ? options.trackList.filter((item) => item && item.title)
            : data && Array.isArray(data.tracks)
              ? data.tracks.filter((item) => item && item.title)
              : [];
    playerState.activeTrackList = tracks;
    playerState.activeTrackIndex = findTrackIndex(tracks, track);

    syncMediaSessionMetadata();
    scheduleUiSync(cardArtUrl);
}

function scheduleUiSync(cardArtUrl) {
    if (typeof cardArtUrl === "string" && cardArtUrl) {
        playerState.pendingUiSyncCardArtUrl = cardArtUrl;
    }

    if (playerState.uiSyncFrame) {
        return;
    }

    playerState.uiSyncFrame = scheduleNextFrame(() => {
        playerState.uiSyncFrame = 0;
        const queuedArtUrl = playerState.pendingUiSyncCardArtUrl || "";
        playerState.pendingUiSyncCardArtUrl = "";
        flushUiSync(queuedArtUrl);
    });
}

function flushUiSync(cardArtUrl) {
    syncWaypointNowPlaying(
        playerState.activeTrack,
        playerState.activeReleaseData,
        cardArtUrl,
    );
    syncTrackButtonsForActiveTrack();
    syncCoverPlaybackState();
    syncPlayerShell();
}

function setupMediaSession() {
    if (!("mediaSession" in navigator)) {
        return;
    }

    const handlers = {
        play: () => {
            // A media-session action is a user choice too: cancel any
            // release request that is still in flight.
            const intent = beginPlaybackIntent();
            const audio = ensureSharedAudio();
            if (audio && audio.paused) {
                const activeTrack = playerState.activeTrack;
                const activeData = playerState.activeReleaseData;
                const activeReleaseUrl = STATE.activeReleaseUrl || "";
                const activeScope = playerState.activePlaybackScope || "";
                const card =
                    getConnectedActiveTrackCard() ||
                    playerState.activeTrackCard;
                audio.play().catch((error) => {
                    handleAudioPlayFailure(error, {
                        card,
                        triggerButton: playerState.activeTrackButton,
                        track: activeTrack,
                        data: activeData,
                        releaseUrl: activeReleaseUrl,
                        playbackScope: activeScope,
                        intent,
                    });
                });
            }
        },
        pause: () => {
            beginPlaybackIntent();
            const audio = ensureSharedAudio();
            if (audio && !audio.paused) {
                audio.pause();
            }
        },
        previoustrack: playPreviousTrack,
        nexttrack: playNextTrack,
        seekbackward: (details) => {
            const offset = Math.abs(Number(details && details.seekOffset) || 10);
            if (seekAudioElement(ensureSharedAudio(), -offset)) {
                syncMediaSessionPositionState();
            }
        },
        seekforward: (details) => {
            const offset = Math.abs(Number(details && details.seekOffset) || 10);
            if (seekAudioElement(ensureSharedAudio(), offset)) {
                syncMediaSessionPositionState();
            }
        },
        seekto: (details) => {
            const audio = ensureSharedAudio();
            const rawTime = details ? Number(details.seekTime) : Number.NaN;
            if (!audio || !Number.isFinite(rawTime)) {
                return;
            }
            const duration = Number(audio.duration);
            const nextTime =
                Number.isFinite(duration) && duration > 0
                    ? Math.min(Math.max(0, rawTime), duration)
                    : Math.max(0, rawTime);
            if (details && details.fastSeek && typeof audio.fastSeek === "function") {
                audio.fastSeek(nextTime);
            } else {
                audio.currentTime = nextTime;
            }
            syncMediaSessionPositionState();
        },
    };

    Object.entries(handlers).forEach(([action, handler]) => {
        try {
            navigator.mediaSession.setActionHandler(action, handler);
        } catch (_error) {
            // Some browsers expose mediaSession but not every action handler.
        }
    });
}

function syncMediaSessionMetadata() {
    if (!("mediaSession" in navigator)) {
        return;
    }

    if (
        !playerState.activeTrack ||
        !playerState.activeReleaseData ||
        typeof MediaMetadata !== "function"
    ) {
        navigator.mediaSession.metadata = null;
        syncMediaSessionState();
        return;
    }

    const track = playerState.activeTrack;
    const data = playerState.activeReleaseData || {};
    const artworkUrl =
        getActiveCardArtUrl(playerState.activeTrackCard) || data.artUrl || "";
    const artwork = artworkUrl
        ? [96, 128, 192, 256, 384, 512].map((size) => ({
              src: artworkUrl,
              sizes: `${size}x${size}`,
          }))
        : [];

    try {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title || data.title || "Bandcamp preview",
            artist: data.artist || "",
            album: data.title || "",
            artwork,
        });
    } catch (_error) {
        navigator.mediaSession.metadata = null;
    }

    syncMediaSessionState();
}

function syncMediaSessionPositionState() {
    if (
        !("mediaSession" in navigator) ||
        typeof navigator.mediaSession.setPositionState !== "function"
    ) {
        return;
    }

    const audio = playerState.sharedAudio;
    if (!audio || !playerState.activeTrack || !playerState.activeReleaseData) {
        try {
            navigator.mediaSession.setPositionState(null);
        } catch (_error) {}
        return;
    }

    const duration = Number(audio.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
        return;
    }

    const position = Math.min(
        Math.max(0, Number(audio.currentTime) || 0),
        duration,
    );
    const playbackRate =
        Number.isFinite(audio.playbackRate) && audio.playbackRate > 0
            ? audio.playbackRate
            : 1;
    try {
        navigator.mediaSession.setPositionState({
            duration,
            playbackRate,
            position,
        });
    } catch (_error) {}
}

function syncMediaSessionState() {
    if (!("mediaSession" in navigator)) {
        return;
    }

    const audio = playerState.sharedAudio;
    if (!audio || !playerState.activeTrack || !playerState.activeReleaseData) {
        try {
            navigator.mediaSession.playbackState = "none";
        } catch (_error) {}
        syncMediaSessionPositionState();
        return;
    }

    try {
        navigator.mediaSession.playbackState = audio.paused
            ? "paused"
            : "playing";
    } catch (_error) {}
    syncMediaSessionPositionState();
}

function findTrackIndex(tracks, track) {
    if (!Array.isArray(tracks) || !track) {
        return -1;
    }

    const exactIndex = tracks.findIndex((item) => {
        return (
            item &&
            track &&
            item.title === track.title &&
            item.streamUrl === track.streamUrl
        );
    });
    if (exactIndex >= 0) {
        return exactIndex;
    }

    return tracks.findIndex(
        (item) => item && track && item.title === track.title,
    );
}

function findPlaybackCard(node) {
    if (!node || typeof node.closest !== "function") {
        return null;
    }

    return (
        node.closest("li.order-entry-panel") ||
        node.closest("li.story.fp") ||
        node.closest(".story") ||
        node.closest("article") ||
        node.closest("li") ||
        null
    );
}

export { getCardArtUrl };

function getPlayerShellNode() {
    return STATE.playerUi && STATE.playerUi.shell instanceof Element
        ? STATE.playerUi.shell
        : null;
}

function findActiveTrackElement(card, track) {
    if (!(card instanceof Element)) {
        return null;
    }

    const trackId = cleanText(track && track.trackId);
    const streamUrl = cleanText(track && track.streamUrl);
    const title = cleanText(track && track.title).toLowerCase();
    const buttons = Array.from(
        card.querySelectorAll(
            ".bcampx__track-link, .bcampx__merge-track-button",
        ),
    );
    const preferredButton =
        (trackId &&
            buttons.find(
                (button) =>
                    cleanText(button.dataset.trackId) === trackId,
            )) ||
        (streamUrl &&
            buttons.find(
                (button) =>
                    cleanText(button.dataset.streamUrl) === streamUrl,
            )) ||
        (title &&
            buttons.find(
                (button) =>
                    cleanText(button.textContent).toLowerCase() === title,
            ));
    if (preferredButton) {
        return (
            preferredButton.closest(".bcampx__track-item") ||
            preferredButton
        );
    }

    if (
        playerState.activeTrackButton instanceof Element &&
        card.contains(playerState.activeTrackButton)
    ) {
        return (
            playerState.activeTrackButton.closest(".bcampx__track-item") ||
            playerState.activeTrackButton
        );
    }

    return null;
}

function recordAutoFollowScroll(card, startY, targetY) {
    autoFollowTracker.record(
        card instanceof Element ? card : null,
        startY,
        targetY,
    );
}

function isChainedAutoFollow(card) {
    return (
        card instanceof Element &&
        autoFollowTracker.isChained(card, window.scrollY)
    );
}

function wasCardFollowedInViewport(card) {
    if (!(card instanceof Element) || !document.contains(card)) {
        return false;
    }

    if (isChainedAutoFollow(card)) {
        return true;
    }

    const safeViewport = measureSafeViewport({
        playerShell: getPlayerShellNode(),
        forScrollTarget: false,
    });
    return isRectVisibleInSafeViewport(card.getBoundingClientRect(), safeViewport);
}

function wasTrackFollowedInViewport(card, trackEl) {
    if (!(card instanceof Element) || !document.contains(card)) {
        return false;
    }

    if (isChainedAutoFollow(card)) {
        return true;
    }

    const safeViewport = measureSafeViewport({
        playerShell: getPlayerShellNode(),
        forScrollTarget: false,
    });
    if (trackEl instanceof Element && document.contains(trackEl)) {
        return isRectVisibleInSafeViewport(
            trackEl.getBoundingClientRect(),
            safeViewport,
        );
    }

    return isRectVisibleInSafeViewport(card.getBoundingClientRect(), safeViewport);
}

function measureCardFollowLayout(card, track) {
    const cardRect = card.getBoundingClientRect();
    const trackEl = findActiveTrackElement(card, track);
    const trackRect =
        trackEl instanceof Element ? trackEl.getBoundingClientRect() : null;
    const safeViewport = measureSafeViewport({
        playerShell: getPlayerShellNode(),
        targetElement: card,
        forScrollTarget: true,
    });
    return {
        cardRect,
        trackRect,
        safeViewport,
        scrollY: Number(window.scrollY) || 0,
    };
}

function scrollCardIntoView(
    card,
    track,
    { recordAutoFollow = false, measured = null } = {},
) {
    if (!(card instanceof Element) || !document.contains(card)) {
        return false;
    }

    const layout = measured || measureCardFollowLayout(card, track);
    const targetTop = computeCardScrollTargetY({
        cardRect: layout.cardRect,
        trackRect: layout.trackRect,
        scrollY: layout.scrollY,
        safeViewport: layout.safeViewport,
        maxScrollY: getMaxScrollY(),
    });
    if (targetTop === null) {
        return false;
    }

    if (recordAutoFollow) {
        recordAutoFollowScroll(card, layout.scrollY, targetTop);
    }
    window.scrollTo({
        top: targetTop,
        behavior: "smooth",
    });
    return true;
}

function scheduleFollowCardIntoViewport(
    card,
    track,
    intent,
    initialScrollY,
    wasChained,
) {
    recordAutoFollowScroll(card, initialScrollY, null);
    scheduleNextFrame(() => {
        if (
            !isPlaybackIntentCurrent(intent) ||
            !(card instanceof Element) ||
            !document.contains(card)
        ) {
            return;
        }

        const currentScrollY = Number(window.scrollY) || 0;
        if (!wasChained && Math.abs(currentScrollY - initialScrollY) > 40) {
            return;
        }

        const measured = measureCardFollowLayout(card, track);
        if (
            !doesCardNeedScroll({
                cardRect: measured.cardRect,
                trackRect: measured.trackRect,
                safeViewport: measured.safeViewport,
            })
        ) {
            return;
        }

        scrollCardIntoView(card, track, {
            recordAutoFollow: true,
            measured,
        });
    });
}

function scheduleFollowTrackRowIntoViewport(
    card,
    track,
    intent,
    initialScrollY,
    wasChained,
) {
    scheduleNextFrame(() => {
        if (
            !isPlaybackIntentCurrent(intent) ||
            !(card instanceof Element) ||
            !document.contains(card)
        ) {
            return;
        }

        const currentScrollY = Number(window.scrollY) || 0;
        if (!wasChained && Math.abs(currentScrollY - initialScrollY) > 40) {
            return;
        }

        const trackEl = findActiveTrackElement(card, track);
        if (!(trackEl instanceof Element) || !document.contains(trackEl)) {
            return;
        }

        const cardRect = card.getBoundingClientRect();
        const trackRect = trackEl.getBoundingClientRect();
        const safeViewport = measureSafeViewport({
            playerShell: getPlayerShellNode(),
            targetElement: card,
            forScrollTarget: true,
        });
        const targetTop = computeTrackRowScrollTargetY({
            cardRect,
            trackRect,
            scrollY: currentScrollY,
            safeViewport,
            maxScrollY: getMaxScrollY(),
        });
        if (targetTop === null || Math.abs(targetTop - currentScrollY) < 2) {
            return;
        }

        recordAutoFollowScroll(card, currentScrollY, targetTop);
        window.scrollTo({
            top: targetTop,
            behavior: "smooth",
        });
    });
}

function syncPlayerClearance(shell, active) {
    const docEl = document.documentElement;
    if (!docEl || !docEl.style) {
        return;
    }

    if (!active) {
        docEl.style.removeProperty("--bcampx-player-clearance");
        return;
    }

    if (!(shell instanceof Element) || shell.hidden) {
        return;
    }

    const rect = shell.getBoundingClientRect();
    const viewportHeight = Number(window.innerHeight) || 0;
    if (rect.height > 0 && viewportHeight > 0 && rect.top < viewportHeight) {
        const clearance = `${Math.ceil(viewportHeight - rect.top + 24)}px`;
        if (docEl.style.getPropertyValue("--bcampx-player-clearance") !== clearance) {
            docEl.style.setProperty("--bcampx-player-clearance", clearance);
        }
    }
}

export function ensurePlayerShell() {
    if (
        STATE.playerUi &&
        STATE.playerHost &&
        document.contains(STATE.playerHost)
    ) {
        return STATE.playerUi;
    }

    if (STATE.playerHost && document.contains(STATE.playerHost)) {
        STATE.playerHost.remove();
    }

    STATE.playerSettingsOpen = false;

    const host = document.createElement("div");
    host.id = "bcampx-player-host";
    host.style.all = "initial";
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483646";
    host.style.pointerEvents = "none";

    const shadowRoot = host.attachShadow({ mode: "open" });
    shadowRoot.append(el("style", { text: getPlayerShellStyles() }));

    const prevButton = createPlayerButton({
        text: "Previous",
        className: "bcampx-player-button",
        title: "Previous track (K)",
        onClick: playPreviousTrack,
    });
    const nextButton = createPlayerButton({
        text: "Next",
        className: "bcampx-player-button",
        title: "Next track (J)",
        onClick: playNextTrack,
    });
    const releaseButton = createPlayerButton({
        className: "bcampx-player-button bcampx-player-button--circle",
        iconName: "open",
        ariaLabel: "Open release",
        title: "Open release (O)",
        onClick: openActiveRelease,
    });
    const favoriteButton = createPlayerButton({
        className: "bcampx-player-button bcampx-player-button--circle bcampx-player-favorite",
        iconName: "favorite",
        ariaLabel: "Add to wishlist",
        ariaPressed: "false",
        title: "Toggle wishlist (W)",
        onClick: toggleActiveWishlist,
    });
    const settingsButton = createPlayerButton({
        className: "bcampx-player-button bcampx-player-button--circle bcampx-player-settings-toggle",
        iconName: "settings",
        ariaLabel: "Open settings",
        ariaHaspopup: "dialog",
        keepFocusOnClick: true,
        onClick: togglePlayerSettingsMenu,
    });
    settingsButton.setAttribute("aria-expanded", "false");
    const settingsWrap = el("div", "bcampx-player-settings", settingsButton);

    const settingsRefs = createPlayerSettingsMenu({
        onContinuousModeChange: syncPlayerShell,
        onAppearanceChange: syncPlayerShellAppearance,
        onShortcutsChange: syncPlayerShortcutTitles,
    });

    const trackLink = el("a", {
        className: "bcampx-player-track",
        href: "#",
        draggable: false,
        text: "Select a preview track",
        attrs: { "aria-label": "Scroll to current track", title: "Scroll to current track (G)" },
        on: { click: handlePlayerTrackLinkClick, keydown: handlePlayerTrackLinkKeydown },
    });
    const storeLink = el("a", {
        className: "bcampx-player-store",
        href: "#",
        target: "_blank",
        rel: "noopener noreferrer",
        text: "No track selected",
    });
    const nativeAudio = el("div", "bcampx-player-native");
    const supportPrompt = createSupportPromptBanner();
    const shell = el(
        "section",
        { className: "bcampx-player-shell", hidden: true },
        supportPrompt,
        el(
            "div",
            "bcampx-player-controls",
            prevButton,
            nextButton,
            el(
                "div",
                "bcampx-player-meta",
                el("div", "bcampx-player-primary", el("div", { className: "bcampx-player-now", text: "Now Playing" }), trackLink),
                storeLink,
            ),
            favoriteButton,
            releaseButton,
            settingsWrap,
        ),
        nativeAudio,
    );

    shadowRoot.append(shell, settingsRefs.settingsMenu);
    appendToDocument(host);

    STATE.playerUi = {
        host,
        shadowRoot,
        shell,
        supportPrompt,
        prevButton,
        nextButton,
        favoriteButton,
        releaseButton,
        settingsWrap,
        settingsButton,
        settingsMenu: settingsRefs.settingsMenu,
        settingsDialog: settingsRefs.settingsDialog,
        settingsSaveErrorBanner: settingsRefs.settingsSaveErrorBanner,
        settingsTabButtons: settingsRefs.settingsTabButtons,
        settingsPanels: settingsRefs.settingsPanels,
        trackRowActionsSettingInput: settingsRefs.trackRowActionsSetting.input,
        autoFillPriceSettingInput: settingsRefs.autoFillPriceSetting.input,
        continuousModeSettingInput: settingsRefs.continuousModeSetting.input,
        collectionCountsSettingInput: settingsRefs.collectionCountsSetting.input,
        tagSearchSettingInput: settingsRefs.tagSearchSetting.input,
        tagSearchSettingDescription: settingsRefs.tagSearchSetting.description,
        keyboardShortcutsSettingInput: settingsRefs.keyboardShortcutsSetting.input,
        appearanceOptionCards: settingsRefs.appearanceOptionCards,
        appearanceAdaptiveStatus: settingsRefs.appearanceAdaptiveStatus,
        shortcutsList: settingsRefs.shortcutsList,
        shortcutsStatusBanner: settingsRefs.shortcutsStatusBanner,
        shortcutsResetAllButton: settingsRefs.shortcutsResetAllButton,
        shortcutRowRefs: settingsRefs.shortcutRowRefs,
        trackLink,
        storeLink,
        nativeAudio,
    };
    STATE.playerHost = host;
    observePlayerShellResize(shell);
    setupPlayerViewportResize();
    subscribeToUserSettingsChanges(() => {
        syncPlayerShellAppearance();
        syncPlayerShortcutTitles();
        syncPlayerSettingsMenu();
        syncPlayerShell();
    });
    subscribeToSupportPromptChanges();

    syncPlayerShellAppearance();
    syncPlayerShortcutTitles();
    syncPlayerSettingsMenu();
    syncPlayerShell();
    return STATE.playerUi;
}

function setupPlayerViewportResize() {
    if (playerState.viewportResizeBound) {
        return;
    }

    playerState.viewportResizeBound = true;
    window.addEventListener(
        "resize",
        () => {
            if (playerState.viewportResizeFrame) {
                return;
            }
            playerState.viewportResizeFrame = scheduleNextFrame(() => {
                playerState.viewportResizeFrame = 0;
                syncPlayerShellAppearance();
                if (STATE.playerSettingsOpen) {
                    refreshSettingsViewportState();
                }
            });
        },
        { passive: true },
    );
}

function syncPlayerShellAppearance() {
    const ui = STATE.playerUi;
    if (!ui || !ui.shell) {
        return;
    }

    const effectiveStyle = resolveEffectivePlayerStyle(
        CONFIG.playerAppearance,
        {
            width: Number(window.innerWidth) || 0,
            height: Number(window.innerHeight) || 0,
        },
    );
    setAttributeIfChanged(ui.shell, "data-player-style", effectiveStyle);
    if (!ui.shell.hidden) {
        syncPlayerClearance(ui.shell, true);
    }
}

function formatActionTooltip(baseLabel, actionId) {
    if (!CONFIG.enableKeyboardShortcuts) {
        return baseLabel;
    }

    const shortcut = getPrimaryShortcutLabel(CONFIG.keyboardShortcuts, actionId);
    return shortcut ? `${baseLabel} (${shortcut})` : baseLabel;
}

function syncPlayerShortcutTitles() {
    const ui = STATE.playerUi;
    if (!ui) {
        return;
    }

    setAttributeIfChanged(
        ui.prevButton,
        "title",
        formatActionTooltip("Previous track", "previous-track"),
    );
    setAttributeIfChanged(
        ui.nextButton,
        "title",
        formatActionTooltip("Next track", "next-track"),
    );
    setAttributeIfChanged(
        ui.releaseButton,
        "title",
        formatActionTooltip("Open release", "open-release"),
    );
    setAttributeIfChanged(
        ui.favoriteButton,
        "title",
        formatActionTooltip("Toggle wishlist", "toggle-wishlist"),
    );
    setAttributeIfChanged(
        ui.trackLink,
        "title",
        formatActionTooltip("Scroll to current track", "scroll-to-active"),
    );
}

function observePlayerShellResize(shell) {
    if (playerState.shellResizeObserver) {
        playerState.shellResizeObserver.disconnect();
        playerState.shellResizeObserver = null;
    }

    if (
        !(shell instanceof Element) ||
        typeof window.ResizeObserver !== "function"
    ) {
        return;
    }

    const observer = new window.ResizeObserver(() => {
        if (!shell.isConnected || shell.hidden) {
            return;
        }
        syncPlayerClearance(shell, true);
    });
    observer.observe(shell);
    playerState.shellResizeObserver = observer;
}

export function togglePlayerSettingsFromExtension() {
    setupPlayerMenuDismissal();
    ensurePlayerShell();
    togglePlayerSettingsMenu();
    return Boolean(STATE.playerSettingsOpen);
}

export function openStandaloneSettingsFromExtension() {
    setupPlayerMenuDismissal();
    ensurePlayerShell();
    openStandalonePlayerSettingsMenu();
    return Boolean(STATE.playerSettingsOpen);
}

function syncPlayerShell() {
    const ui = ensurePlayerShell();
    const hasTrack = Boolean(playerState.activeTrack && playerState.activeReleaseData);

    setBooleanPropertyIfChanged(ui.shell, "hidden", !hasTrack);
    toggleClassIfChanged(
        document.documentElement,
        "bcampx-player-active",
        hasTrack,
    );
    if (!hasTrack) {
        hideSupportPromptBanner();
        syncPlayerClearance(ui.shell, false);
        return;
    }

    const audio = ensureSharedAudio();

    const track = playerState.activeTrack;
    const data = playerState.activeReleaseData || {};
    const releaseUrl = STATE.activeReleaseUrl || "#";
    const navigationState = getPlayerNavigationState();
    ensureRemotePlayerWishlistState(releaseUrl);
    const favoriteState = getPlayerFavoriteState(releaseUrl);
    setBooleanPropertyIfChanged(
        ui.prevButton,
        "disabled",
        !navigationState.canGoPrev,
    );
    setBooleanPropertyIfChanged(
        ui.nextButton,
        "disabled",
        !navigationState.canGoNext,
    );
    applyPlayerFavoriteState(ui.favoriteButton, favoriteState);
    setBooleanPropertyIfChanged(
        ui.releaseButton,
        "disabled",
        !releaseUrl || releaseUrl === "#",
    );
    setTextContentIfChanged(
        ui.trackLink,
        `${data.artist || ""}${data.artist && track.title ? " - " : ""}${track.title || data.title || ""}` ||
            "Select a preview track",
    );
    setTextContentIfChanged(
        ui.storeLink,
        data.title && data.artist
            ? `${data.title} / ${data.artist}`
            : data.title || data.artist || "No track selected",
    );
    ui.storeLink.href = releaseUrl;
    attachSharedAudioToPlayer(ui.nativeAudio, audio);
    syncPlayerClearance(ui.shell, true);
}

function handlePlayerTrackLinkClick(event) {
    event.preventDefault();
    if (
        event &&
        event.detail > 0 &&
        event.currentTarget &&
        typeof event.currentTarget.blur === "function"
    ) {
        event.currentTarget.blur();
    }
    void scrollToActiveTrackCard();
}

function handlePlayerTrackLinkKeydown(event) {
    if (event.key !== " " && event.key !== "Spacebar") {
        return;
    }

    event.preventDefault();
    void scrollToActiveTrackCard();
}

function getPlayerNavigationState() {
    const hasPreviousTrack =
        findAdjacentPlayableTrackIndex(
            playerState.activeTrackList,
            playerState.activeTrackIndex,
            -1,
        ) >= 0;
    const hasNextTrack =
        findAdjacentPlayableTrackIndex(
            playerState.activeTrackList,
            playerState.activeTrackIndex,
            1,
        ) >= 0;
    if (
        !CONFIG.continuousMode ||
        (hasPreviousTrack && hasNextTrack)
    ) {
        return {
            canGoPrev: hasPreviousTrack,
            canGoNext: hasNextTrack,
        };
    }

    const neighborState = getNeighborPlaybackAvailability({
        needPrevious: !hasPreviousTrack,
        needNext: !hasNextTrack,
    });
    return {
        canGoPrev: hasPreviousTrack || neighborState.hasPrevious,
        canGoNext: hasNextTrack || neighborState.hasNext,
    };
}

function playPreviousTrack() {
    void playAdjacentTrackOrNeighbor(-1);
}

function playNextTrack() {
    void playAdjacentTrackOrNeighbor(1);
}


async function playAdjacentTrackOrNeighbor(offset) {
    if (playAdjacentTrack(offset)) {
        return true;
    }

    if (!CONFIG.continuousMode) {
        return false;
    }

    return playNeighborPlayableRelease(offset);
}

function playAdjacentTrack(offset) {
    if (
        !Array.isArray(playerState.activeTrackList) ||
        playerState.activeTrackIndex < 0
    ) {
        return false;
    }

    const nextIndex = findAdjacentPlayableTrackIndex(
        playerState.activeTrackList,
        playerState.activeTrackIndex,
        offset,
    );
    if (nextIndex < 0) {
        return false;
    }

    const nextTrack = playerState.activeTrackList[nextIndex];
    if (!nextTrack || !nextTrack.streamUrl) {
        return false;
    }

    const card = getConnectedActiveTrackCard() || playerState.activeTrackCard;
    const previousTrackEl = findActiveTrackElement(card, playerState.activeTrack);
    const wasChained = isChainedAutoFollow(card);
    const shouldFollow = wasTrackFollowedInViewport(card, previousTrackEl);
    const initialScrollY = Number(window.scrollY) || 0;
    const cardArtUrl = getActiveCardArtUrl(card);
    const intent = beginPlaybackIntent();
    playerState.activeTrackIndex = nextIndex;
    playerState.activeTrack = nextTrack;

    const audio = ensureSharedAudio();
    if (!audio) {
        return false;
    }

    audio.src = nextTrack.streamUrl;
    syncActiveTrackUi(cardArtUrl);
    const activeData = playerState.activeReleaseData;
    const activeReleaseUrl = STATE.activeReleaseUrl || "";
    const activeScope = playerState.activePlaybackScope || "";
    audio.play().catch((error) => {
        handleAudioPlayFailure(error, {
            card,
            triggerButton: null,
            track: nextTrack,
            data: activeData,
            releaseUrl: activeReleaseUrl,
            playbackScope: activeScope,
            intent,
        });
    });
    syncFavoriteButtonState();
    if (shouldFollow) {
        scheduleFollowTrackRowIntoViewport(
            card,
            nextTrack,
            intent,
            initialScrollY,
            wasChained,
        );
    }
    return true;
}

function findAdjacentPlayableTrackIndex(tracks, startIndex, offset) {
    if (!Array.isArray(tracks) || !tracks.length || !offset) {
        return -1;
    }

    const step = offset > 0 ? 1 : -1;
    let index = startIndex + step;
    while (index >= 0 && index < tracks.length) {
        const track = tracks[index];
        if (track && track.streamUrl) {
            return index;
        }
        index += step;
    }

    return -1;
}

async function continuePlaybackAfterTrackEnd() {
    const audio = ensureSharedAudio();
    if (!audio || !audio.ended) {
        return false;
    }

    if (playAdjacentTrack(1)) {
        return true;
    }

    if (!CONFIG.continuousMode) {
        return false;
    }

    return playNeighborPlayableRelease(1);
}

async function playNeighborPlayableRelease(offset) {
    const neighbors = getNeighborPlayableReleases(offset);
    if (!neighbors.length) {
        return false;
    }

    const previousCard = getConnectedActiveTrackCard();
    const wasChained = isChainedAutoFollow(previousCard);
    const shouldFollow = wasCardFollowedInViewport(previousCard);
    const initialScrollY = Number(window.scrollY) || 0;
    const intent = beginPlaybackIntent();
    for (const neighbor of neighbors) {
        try {
            const preview =
                neighbor.playbackScope === "collection-grid"
                    ? getCollectionGridFeaturedPreview(neighbor.card)
                    : null;
            const data = preview
                ? preview.data
                : await getAvailableOrFetchReleaseDataForCard(
                      neighbor.card,
                      neighbor.releaseUrl,
                  );
            // The user may have picked something else while the neighbor
            // was loading; the resolved data is still worth caching, but it
            // must not take over playback.
            if (!isPlaybackIntentCurrent(intent)) {
                return false;
            }
            const track =
                preview
                    ? preview.track
                    : neighbor.playbackScope === "collection-grid"
                    ? findFeaturedTrackForCard(neighbor.card, null, data)
                    : offset < 0
                      ? findLastPlayableTrack(data)
                      : findFeaturedTrackForCard(neighbor.card, null, data) ||
                        findFirstPlayableTrack(data);
            if (!track || !track.streamUrl) {
                continue;
            }

            playTrackForCard(
                neighbor.card,
                null,
                track,
                data,
                neighbor.releaseUrl,
                neighbor.playbackScope === "collection-grid"
                    ? {
                          playbackScope: "collection-grid",
                          trackList: [track],
                          intent,
                      }
                    : { intent },
            );
            if (neighbor.playbackScope === "collection-grid") {
                observeCollectionCoverState();
            }
            if (shouldFollow) {
                scheduleFollowCardIntoViewport(
                    neighbor.card,
                    track,
                    intent,
                    initialScrollY,
                    wasChained,
                );
            }
            return true;
        } catch (_error) {
            continue;
        }
    }

    return false;
}

function isCheckoutPlaybackCard(card) {
    return Boolean(
        card instanceof Element && card.matches("li.order-entry-panel"),
    );
}

function getCheckoutPlaybackCards(currentCard) {
    const checkoutRoot =
        currentCard && typeof currentCard.closest === "function"
            ? currentCard.closest("#checkout")
            : null;
    if (!checkoutRoot) {
        return [];
    }

    return Array.from(
        checkoutRoot.querySelectorAll(
            ".order-recap li.order-entry-panel[data-bcampx-release-url]",
        ),
    );
}

function getNeighborPlayableReleases(offset) {
    const currentCard = getStoryRoot(playerState.activeTrackCard) || playerState.activeTrackCard;
    if (!(currentCard instanceof Element) || !offset) {
        return [];
    }

    const checkoutPlayback = isCheckoutPlaybackCard(currentCard);
    const collectionGridPlayback = !checkoutPlayback && findCollectionGridCard(currentCard);
    const cards = checkoutPlayback
        ? getCheckoutPlaybackCards(currentCard)
        : collectionGridPlayback
          ? getCollectionGridPlaybackCards(currentCard)
          : FEED_RUNTIME_HOOKS.getStoryCardsFromRoots([document]);
    const currentIndex = cards.indexOf(currentCard);
    if (currentIndex < 0) {
        return [];
    }

    const neighbors = [];
    const step = offset > 0 ? 1 : -1;
    for (
        let index = currentIndex + step;
        index >= 0 && index < cards.length;
        index += step
    ) {
        const card = cards[index];
        if (
            !checkoutPlayback &&
            (collectionGridPlayback
                ? !isCollectionGridPlaybackCandidate(card)
                : !isContinuousPlaybackCandidate(card))
        ) {
            continue;
        }

        const releaseUrl = checkoutPlayback
            ? card.getAttribute("data-bcampx-release-url")
            : getCardPrimaryReleaseUrl(card);
        const normalizedReleaseUrl = normalizeReleaseUrl(releaseUrl);
        if (
            !normalizedReleaseUrl ||
            normalizedReleaseUrl === normalizeReleaseUrl(STATE.activeReleaseUrl || "")
        ) {
            continue;
        }

        neighbors.push({
            card,
            releaseUrl: normalizedReleaseUrl,
            playbackScope: collectionGridPlayback
                ? "collection-grid"
                : "",
        });
    }

    return neighbors;
}

function getCachedStoryCards(currentCard) {
    const parent =
        currentCard instanceof Element ? currentCard.parentElement : null;
    const parentChildCount = parent ? parent.childElementCount : -1;
    const cached = playerState.storyCardsCache;
    if (
        cached &&
        cached.doc === document &&
        cached.version === STATE.memoVersion &&
        cached.parent === parent &&
        cached.parentChildCount === parentChildCount
    ) {
        return cached.cards;
    }

    const cards = FEED_RUNTIME_HOOKS.getStoryCardsFromRoots([document]);
    playerState.storyCardsCache = {
        doc: document,
        version: STATE.memoVersion,
        parent,
        parentChildCount,
        cards,
    };
    return cards;
}

function isMatchingNeighborCard(
    card,
    collectionGridPlayback,
    checkoutPlayback,
    activeReleaseUrl,
) {
    if (!(card instanceof Element)) {
        return false;
    }

    if (checkoutPlayback) {
        if (!card.matches("li.order-entry-panel[data-bcampx-release-url]")) {
            return false;
        }
        const releaseUrl = normalizeReleaseUrl(
            card.getAttribute("data-bcampx-release-url") || "",
        );
        return Boolean(releaseUrl && releaseUrl !== activeReleaseUrl);
    }

    if (collectionGridPlayback) {
        if (
            !card.matches(".collection-item-container") ||
            !isCollectionGridPlaybackCandidate(card)
        ) {
            return false;
        }
    } else if (
        !card.matches(FEED_CARD_ROOT_SELECTOR) ||
        !isContinuousPlaybackCandidate(card)
    ) {
        return false;
    }

    const releaseUrl = normalizeReleaseUrl(getCardPrimaryReleaseUrl(card));
    return Boolean(releaseUrl && releaseUrl !== activeReleaseUrl);
}

function hasSiblingNeighborPlaybackCandidate(
    currentCard,
    offset,
    collectionGridPlayback,
    checkoutPlayback,
    activeReleaseUrl,
) {
    let sibling =
        offset > 0
            ? currentCard.nextElementSibling
            : currentCard.previousElementSibling;
    while (sibling) {
        if (
            isMatchingNeighborCard(
                sibling,
                collectionGridPlayback,
                checkoutPlayback,
                activeReleaseUrl,
            )
        ) {
            return true;
        }
        sibling =
            offset > 0
                ? sibling.nextElementSibling
                : sibling.previousElementSibling;
    }
    return false;
}

function getNeighborPlaybackAvailability(options = {}) {
    const needPrevious = options.needPrevious !== false;
    const needNext = options.needNext !== false;
    const currentCard = getStoryRoot(playerState.activeTrackCard) || playerState.activeTrackCard;
    if (!(currentCard instanceof Element) || (!needPrevious && !needNext)) {
        return { hasPrevious: false, hasNext: false };
    }

    const checkoutPlayback = isCheckoutPlaybackCard(currentCard);
    const collectionGridPlayback = !checkoutPlayback && findCollectionGridCard(currentCard);
    const activeReleaseUrl = normalizeReleaseUrl(STATE.activeReleaseUrl || "");

    let hasPrevious =
        needPrevious &&
        hasSiblingNeighborPlaybackCandidate(
            currentCard,
            -1,
            collectionGridPlayback,
            checkoutPlayback,
            activeReleaseUrl,
        );
    let hasNext =
        needNext &&
        hasSiblingNeighborPlaybackCandidate(
            currentCard,
            1,
            collectionGridPlayback,
            checkoutPlayback,
            activeReleaseUrl,
        );

    const stillNeedPrevious = needPrevious && !hasPrevious;
    const stillNeedNext = needNext && !hasNext;
    if (!stillNeedPrevious && !stillNeedNext) {
        return { hasPrevious, hasNext };
    }

    // In a flat collection grid/list, direct siblings are the complete set of
    // items in that grid; hitting a boundary needs no full-grid scan.
    if (
        collectionGridPlayback &&
        currentCard.parentElement &&
        currentCard.parentElement.matches(".collection-grid, .collection-list")
    ) {
        return { hasPrevious, hasNext };
    }

    const cards = checkoutPlayback
        ? getCheckoutPlaybackCards(currentCard)
        : collectionGridPlayback
          ? getCollectionGridPlaybackCards(currentCard)
          : getCachedStoryCards(currentCard);
    const currentIndex = cards.indexOf(currentCard);
    if (currentIndex < 0) {
        return { hasPrevious, hasNext };
    }

    if (stillNeedPrevious) {
        hasPrevious = hasNeighborPlaybackCandidate(
            cards,
            currentIndex,
            -1,
            collectionGridPlayback,
            checkoutPlayback,
        );
    }
    if (stillNeedNext) {
        hasNext = hasNeighborPlaybackCandidate(
            cards,
            currentIndex,
            1,
            collectionGridPlayback,
            checkoutPlayback,
        );
    }

    return { hasPrevious, hasNext };
}

function hasNeighborPlaybackCandidate(
    cards,
    currentIndex,
    offset,
    collectionGridPlayback,
    checkoutPlayback = false,
) {
    const step = offset > 0 ? 1 : -1;
    const activeReleaseUrl = normalizeReleaseUrl(STATE.activeReleaseUrl || "");
    for (
        let index = currentIndex + step;
        index >= 0 && index < cards.length;
        index += step
    ) {
        const card = cards[index];
        if (
            !checkoutPlayback &&
            (collectionGridPlayback
                ? !isCollectionGridPlaybackCandidate(card)
                : !isContinuousPlaybackCandidate(card))
        ) {
            continue;
        }

        const releaseUrl = normalizeReleaseUrl(
            checkoutPlayback
                ? card.getAttribute("data-bcampx-release-url")
                : getCardPrimaryReleaseUrl(card),
        );
        if (releaseUrl && releaseUrl !== activeReleaseUrl) {
            return true;
        }
    }

    return false;
}

function getCollectionGridPlaybackCards(card) {
    const grid =
        (card && card.closest(".collection-grid, .collection-list")) ||
        (card && card.parentElement);
    if (!grid) {
        return [];
    }

    const cached = playerState.collectionGridCardsCache;
    const childCount = grid.childElementCount;
    if (
        cached &&
        cached.grid === grid &&
        cached.version === STATE.memoVersion &&
        cached.childCount === childCount
    ) {
        return cached.cards;
    }

    const cards = Array.from(
        grid.querySelectorAll(".collection-item-container"),
    ).filter((item) => item instanceof Element);
    playerState.collectionGridCardsCache = {
        grid,
        version: STATE.memoVersion,
        childCount,
        cards,
    };
    return cards;
}

function isCollectionGridPlaybackCandidate(card) {
    if (!(card instanceof Element) || isFullDiscographyCard(card)) {
        return false;
    }

    const releaseUrl = normalizeReleaseUrl(getCardPrimaryReleaseUrl(card));
    if (!releaseUrl) {
        return false;
    }

    return !(
        isWebExtensionHost() &&
        isCustomDomainReleaseUrl(releaseUrl) &&
        !hasExtensionHostPermission(releaseUrl)
    );
}

function isContinuousPlaybackCandidate(card) {
    if (!(card instanceof Element)) {
        return false;
    }

    if (
        card.closest(EXCLUDED_SECTION_SELECTOR) ||
        isFullDiscographyCard(card) ||
        isMalformedFeedCard(card) ||
        isAlsoBoughtRecommendationCard(card) ||
        card.getAttribute(MERGED_CHILD_ATTR) === "true"
    ) {
        return false;
    }

    const releaseUrl = normalizeReleaseUrl(getCardPrimaryReleaseUrl(card));
    if (!releaseUrl) {
        return false;
    }

    if (
        isWebExtensionHost() &&
        isCustomDomainReleaseUrl(releaseUrl) &&
        !hasExtensionHostPermission(releaseUrl)
    ) {
        return false;
    }

    return true;
}

async function getAvailableOrFetchReleaseDataForCard(card, releaseUrl) {
    const controller = getCardController(card);
    const available = getAvailableReleaseDataForCard(card, releaseUrl);
    if (available) {
        return waitForPlayableReleaseData(controller, available);
    }

    if (controller && typeof controller.fetchAndRender === "function") {
        // Data and rendering are one step. Marking the controller loaded
        // without painting the tracklist left the card stuck on its
        // loading text with no observer left to fix it.
        try {
            await controller.fetchAndRender({ auto: true });
        } catch (_error) {
            // Fall through to the plain fetch below.
        }
        const rendered =
            controller.data &&
            Array.isArray(controller.data.tracks) &&
            controller.data.tracks.length
                ? controller.data
                : null;
        if (rendered) {
            return waitForPlayableReleaseData(controller, rendered);
        }
    }

    const result = await getReleaseData(
        getCardReleaseRequestContext(card, releaseUrl),
    );
    return result.data;
}

// A cached-snapshot render deliberately drops non-native stream URLs until
// the background refresh finishes. Answering a play request from that
// snapshot finds nothing playable, so wait for the refresh first.
async function waitForPlayableReleaseData(controller, data) {
    const hasPlayable = Boolean(
        data &&
            Array.isArray(data.tracks) &&
            data.tracks.some((track) => track && track.streamUrl),
    );
    if (hasPlayable || !controller || !controller.refreshPromise) {
        return data;
    }

    try {
        await controller.refreshPromise;
    } catch (_error) {
        return data;
    }

    const refreshed = controller.data;
    return refreshed &&
        Array.isArray(refreshed.tracks) &&
        refreshed.tracks.length
        ? refreshed
        : data;
}

// The card rebuilt its tracklist (first load or background refresh) while
// this release is the one playing. The player keeps its own filtered copy
// of the queue, so it has to follow the new data or Next/ended would keep
// walking the stale list.
export function syncActivePlaybackReleaseData(releaseUrl, data) {
    if (!data || !STATE.activeReleaseUrl) {
        return;
    }
    if (
        normalizeReleaseUrl(releaseUrl) !==
        normalizeReleaseUrl(STATE.activeReleaseUrl)
    ) {
        return;
    }

    const previousTrack = playerState.activeTrack;
    playerState.activeReleaseData = data;

    // Collection-grid playback deliberately plays only the featured
    // preview track; keep that scope instead of expanding to the album.
    if (playerState.activePlaybackScope === "collection-grid") {
        syncMediaSessionMetadata();
        return;
    }

    const tracks = Array.isArray(data.tracks)
        ? data.tracks.filter((track) => track && track.title)
        : [];
    if (!tracks.length) {
        return;
    }

    // The cached-snapshot render used while a refresh runs drops
    // non-native stream URLs. Replacing a playable queue with that
    // snapshot would disable Next for the whole album until the refresh
    // lands, so keep the working list and only refresh the release data.
    const previousList = Array.isArray(playerState.activeTrackList)
        ? playerState.activeTrackList
        : [];
    const incomingPlayable = tracks.some(
        (track) => track && track.streamUrl,
    );
    const currentPlayable = previousList.some(
        (track) => track && track.streamUrl,
    );
    if (!incomingPlayable && currentPlayable) {
        syncMediaSessionMetadata();
        return;
    }

    playerState.activeTrackList = tracks;
    // Locate the playing track by stream or id only. Matching by title
    // alone can pick a different track that happens to share the name,
    // which would move the queue position while the audio keeps playing
    // the original stream.
    const index = findActiveTrackIndex(tracks, previousTrack);
    playerState.activeTrackIndex = index;
    if (index >= 0) {
        const nextTrack = tracks[index];
        if (nextTrack.streamUrl && nextTrack !== previousTrack) {
            playerState.activeTrack = nextTrack;
            syncMediaSessionMetadata();
        }
    }
    scheduleUiSync(
        getActiveCardArtUrl(playerState.activeTrackCard) || "",
    );
}

function findActiveTrackIndex(tracks, track) {
    if (!Array.isArray(tracks) || !tracks.length || !track) {
        return -1;
    }

    const streamUrl = cleanText(track.streamUrl);
    if (streamUrl) {
        const byStream = tracks.findIndex(
            (candidate) =>
                candidate && cleanText(candidate.streamUrl) === streamUrl,
        );
        if (byStream >= 0) {
            return byStream;
        }
    }

    const trackId = cleanText(track.trackId);
    if (trackId) {
        const byId = tracks.findIndex(
            (candidate) =>
                candidate && cleanText(candidate.trackId) === trackId,
        );
        if (byId >= 0) {
            return byId;
        }
    }

    // A rotated stream URL plus a missing track id leaves nothing but the
    // title. Accept it only when it is unambiguous for this release; two
    // tracks with the same name must never be swapped silently.
    const title = cleanText(track.title).toLowerCase();
    if (!title) {
        return -1;
    }
    const titleMatches = [];
    tracks.forEach((candidate, index) => {
        if (cleanText(candidate && candidate.title).toLowerCase() === title) {
            titleMatches.push(index);
        }
    });
    return titleMatches.length === 1 ? titleMatches[0] : -1;
}

function findFirstPlayableTrack(data) {
    const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
    return tracks.find((track) => track && track.streamUrl) || null;
}

function findLastPlayableTrack(data) {
    const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
    for (let index = tracks.length - 1; index >= 0; index -= 1) {
        const track = tracks[index];
        if (track && track.streamUrl) {
            return track;
        }
    }
    return null;
}

function findTrackButtonByStreamUrl(root, streamUrl, exactSelector) {
    if (!root || !streamUrl) {
        return null;
    }

    if (exactSelector) {
        return root.querySelector(exactSelector);
    }

    return (
        Array.from(
            root.querySelectorAll(
                ".bcampx__track-link, .bcampx__merge-track-button",
            ),
        ).find((button) => button.dataset.streamUrl === streamUrl) || null
    );
}

function syncTrackButtonsForActiveTrack() {
    const streamUrl = playerState.activeTrack && playerState.activeTrack.streamUrl;
    if (!streamUrl) {
        clearActiveTrackButton();
        return;
    }

    if (playerState.activePlaybackScope === "collection-grid") {
        clearActiveTrackButton();
        return;
    }

    const currentButton = playerState.activeTrackButton;
    if (
        currentButton &&
        currentButton.isConnected &&
        currentButton.dataset &&
        currentButton.dataset.streamUrl === streamUrl
    ) {
        toggleClassIfChanged(currentButton, "bcampx__track-link--active", true);
        return;
    }

    clearActiveTrackButton();

    const escapedUrl =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(streamUrl)
            : "";
    const exactSelector = escapedUrl
        ? `.bcampx__track-link[data-stream-url="${escapedUrl}"], .bcampx__merge-track-button[data-stream-url="${escapedUrl}"]`
        : "";

    const activeCard =
        playerState.activeTrackCard && playerState.activeTrackCard.isConnected
            ? playerState.activeTrackCard
            : null;
    const activeButton =
        (activeCard &&
            findTrackButtonByStreamUrl(activeCard, streamUrl, exactSelector)) ||
        findTrackButtonByStreamUrl(document, streamUrl, exactSelector);

    if (activeButton) {
        setActiveTrackButton(activeButton);
    }
}

function openActiveRelease() {
    if (!STATE.activeReleaseUrl) {
        return;
    }

    window.open(STATE.activeReleaseUrl, "_blank", "noopener");
}

async function scrollToActiveTrackCard() {
    await activateActiveTrackFanGrid();
    const activeCard =
        getConnectedActiveTrackCard() ||
        findActiveTrackCardByRelease();
    if (!activeCard) {
        return;
    }

    playerState.activeTrackCard = activeCard;
    scrollCardIntoView(activeCard, playerState.activeTrack);
}

async function activateActiveTrackFanGrid() {
    const grid = playerState.activeTrackFanGridNode;
    if (
        !(grid instanceof Element) ||
        !grid.isConnected ||
        grid.classList.contains("active")
    ) {
        return;
    }

    const tab = grid.id
        ? document.querySelector(
              `[data-grid-id="${CSS.escape(grid.id)}"]`,
          )
        : null;
    if (!(tab instanceof HTMLElement)) {
        return;
    }

    tab.click();
    scheduleFanCollectionFeedContextSync();
    for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 25));
        if (
            grid.classList.contains("active") &&
            findActiveTrackCardByRelease()
        ) {
            return;
        }
    }
}

function findActiveTrackCardByRelease() {
    const releaseUrl = normalizeReleaseUrl(STATE.activeReleaseUrl || "");
    if (!releaseUrl) {
        return null;
    }

    const grid = playerState.activeTrackFanGridNode;
    const root =
        grid instanceof Element && grid.isConnected ? grid : document;
    return (
        Array.from(
            root.querySelectorAll(
                ".bcampx-label-feed-card[data-bcampx-release-url]",
            ),
        ).find(
            (card) =>
                normalizeReleaseUrl(
                    card.getAttribute("data-bcampx-release-url") || "",
                ) === releaseUrl,
        ) || null
    );
}

function attachSharedAudioToPlayer(container, audio) {
    if (!container || !audio) {
        return;
    }

    if (audio.parentElement === container) {
        return;
    }

    audio.controls = true;
    audio.preload = "metadata";
    audio.classList.add("bcampx-player-audio");
    audio.style.display = "block";
    audio.style.visibility = "visible";
    audio.style.opacity = "1";
    audio.style.width = "100%";
    audio.style.position = "static";
    audio.style.pointerEvents = "auto";
    if (audio.parentElement !== container) {
        container.textContent = "";
        container.append(audio);
    }
}

function getPlayerShellStyles() {
    return PLAYER_SHELL_CSS;
}

function pauseBandcampPageAudio() {
    if (!playerState.pageAudio) {
        playerState.pageAudio =
            document.querySelector("body > audio") ||
            document.querySelector("audio") ||
            null;
    }
    if (
        playerState.pageAudio &&
        playerState.pageAudio !== playerState.sharedAudio &&
        typeof playerState.pageAudio.pause === "function"
    ) {
        playerState.pageAudio.pause();
    }
}

function ensureWaypointPlayPauseButton(waypoint) {
    if (!waypoint) {
        return null;
    }

    let button = waypoint.querySelector(".bcampx__waypoint-toggle");
    if (!button) {
        button = el("button", {
            type: "button",
            className: "bcampx__waypoint-toggle",
            attrs: { "aria-label": "Pause" },
            on: { click: handleWaypointToggleClick },
        });
        waypoint.append(button);
    }

    updateWaypointPlayPauseButton(button);
    return button;
}

function handleWaypointToggleClick(event) {
    event.preventDefault();
    event.stopPropagation();

    const audio = ensureSharedAudio();
    if (!audio) {
        return;
    }

    // Pausing or resuming from the player shell is a new playback intent;
    // a release request that is still loading must not override it.
    const intent = beginPlaybackIntent();

    if (audio.paused) {
        const activeTrack = playerState.activeTrack;
        const activeData = playerState.activeReleaseData;
        const activeReleaseUrl = STATE.activeReleaseUrl || "";
        const activeScope = playerState.activePlaybackScope || "";
        const card =
            getConnectedActiveTrackCard() || playerState.activeTrackCard;
        audio.play().catch((error) => {
            handleAudioPlayFailure(error, {
                card,
                triggerButton: playerState.activeTrackButton,
                track: activeTrack,
                data: activeData,
                releaseUrl: activeReleaseUrl,
                playbackScope: activeScope,
                intent,
            });
        });
    } else {
        audio.pause();
    }
}

function updateWaypointPlayPauseButton(existingButton) {
    const waypoint = document.querySelector("#track_play_waypoint");
    if (!waypoint || !isWaypointVisible(waypoint)) {
        return;
    }

    const button =
        existingButton ||
        waypoint.querySelector(".bcampx__waypoint-toggle");
    if (!button) {
        return;
    }

    const audio = ensureSharedAudio();
    const isPaused = !audio || audio.paused;
    setTextContentIfChanged(button, isPaused ? "Play" : "Pause");
    setAttributeIfChanged(
        button,
        "aria-label",
        isPaused ? "Play" : "Pause",
    );
    toggleClassIfChanged(button, "bcampx__waypoint-toggle--paused", isPaused);
}

export function setupPlayerKeyboardShortcuts() {
    if (playerState.keyboardShortcutsInitialized) {
        return;
    }

    playerState.keyboardShortcutsInitialized = true;
    document.addEventListener(
        "keydown",
        (event) => {
            if (event && event.key === "Tab") {
                playerState.lastTabKeyAt = Date.now();
            }
        },
        true,
    );
    document.addEventListener(
        "keydown",
        createPlayerShortcutKeydownHandler({
            isEnabled: () =>
                !!CONFIG.enableKeyboardShortcuts && !STATE.playerSettingsOpen,
            hasActiveTrack: () =>
                Boolean(playerState.activeTrack && playerState.activeReleaseData),
            getBindings: () => CONFIG.keyboardShortcuts,
            onAction: executePlayerShortcutAction,
        }),
    );
}

function executePlayerShortcutAction(action) {
    if (!action || !action.type) {
        return false;
    }

    switch (action.type) {
        case "toggle-play": {
            const audio = ensureSharedAudio();
            if (!audio) {
                return false;
            }
            const intent = beginPlaybackIntent();
            if (audio.paused) {
                const activeTrack = playerState.activeTrack;
                const activeData = playerState.activeReleaseData;
                const activeReleaseUrl = STATE.activeReleaseUrl || "";
                const activeScope = playerState.activePlaybackScope || "";
                const card =
                    getConnectedActiveTrackCard() ||
                    playerState.activeTrackCard;
                audio.play().catch((error) => {
                    handleAudioPlayFailure(error, {
                        card,
                        triggerButton: playerState.activeTrackButton,
                        track: activeTrack,
                        data: activeData,
                        releaseUrl: activeReleaseUrl,
                        playbackScope: activeScope,
                        intent,
                    });
                });
            } else {
                audio.pause();
            }
            return true;
        }
        case "seek":
            return seekAudioElement(ensureSharedAudio(), action.deltaSeconds);
        case "next-track":
            playNextTrack();
            return true;
        case "previous-track":
            playPreviousTrack();
            return true;
        case "next-release":
            void playNeighborPlayableRelease(1);
            return true;
        case "previous-release":
            void playNeighborPlayableRelease(-1);
            return true;
        case "toggle-wishlist": {
            const releaseUrl = STATE.activeReleaseUrl || "";
            const favoriteState = getPlayerFavoriteState(releaseUrl);
            if (
                !favoriteState ||
                favoriteState.hidden ||
                favoriteState.disabled ||
                favoriteState.pending
            ) {
                return false;
            }
            void toggleActiveWishlist();
            return true;
        }
        case "scroll-to-active":
            void scrollToActiveTrackCard();
            return true;
        case "toggle-mute":
            return toggleAudioMute(ensureSharedAudio());
        case "open-release":
            if (!STATE.activeReleaseUrl) {
                return false;
            }
            openActiveRelease();
            return true;
        default:
            return false;
    }
}

registerPlayerWishlistContext({
    getActiveCard: getConnectedActiveTrackCard,
    getActiveReleaseData: () => playerState.activeReleaseData,
    getActiveFanGrid: () => playerState.activeTrackFanGridNode,
});
