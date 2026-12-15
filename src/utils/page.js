import { CONFIG, STATE, USER_SETTINGS_KEY } from "../state.js";
import { parseJsonAttribute } from "./dom.js";
import { getExternalHostApi } from "./host-bridge.js";
import { normalizePlayerAppearance } from "./player-appearance.js";
import {
    normalizeKeyboardShortcuts,
    serializeKeyboardShortcutOverrides,
} from "./shortcuts.js";
import { storageGet, storageSet } from "./storage.js";
import { cleanText } from "./text-format.js";
import { isBandcampFanCollectionPageUrl } from "./url.js";

export async function loadUserSettings() {
    const stored = await storageGet(USER_SETTINGS_KEY, null);
    applyUserSettings(stored);
}

export function applyUserSettings(value) {
    const settings = value && typeof value === "object" ? value : {};
    CONFIG.enableTrackRowActions = coerceBooleanSetting(
        settings.enableTrackRowActions,
        true,
    );
    CONFIG.continuousMode = coerceBooleanSetting(
        settings.continuousMode,
        false,
    );
    CONFIG.autoFillMinimumPrice = coerceBooleanSetting(
        settings.autoFillMinimumPrice,
        false,
    );
    CONFIG.showCollectionCounts = coerceBooleanSetting(
        settings.showCollectionCounts,
        false,
    );
    CONFIG.enableTagSearch = coerceBooleanSetting(
        settings.enableTagSearch,
        false,
    );
    CONFIG.enableKeyboardShortcuts = coerceBooleanSetting(
        settings.enableKeyboardShortcuts,
        true,
    );
    CONFIG.playerAppearance = normalizePlayerAppearance(
        settings.playerAppearance,
    );
    CONFIG.keyboardShortcuts = normalizeKeyboardShortcuts(
        settings.keyboardShortcuts,
    );
}

function coerceBooleanSetting(value, fallback) {
    if (typeof value === "boolean") {
        return value;
    }

    if (value === "true") {
        return true;
    }

    if (value === "false") {
        return false;
    }

    return fallback;
}

function getSerializableUserSettings() {
    return {
        enableTrackRowActions: !!CONFIG.enableTrackRowActions,
        continuousMode: !!CONFIG.continuousMode,
        autoFillMinimumPrice: !!CONFIG.autoFillMinimumPrice,
        showCollectionCounts: !!CONFIG.showCollectionCounts,
        enableTagSearch: !!CONFIG.enableTagSearch,
        enableKeyboardShortcuts: !!CONFIG.enableKeyboardShortcuts,
        playerAppearance: normalizePlayerAppearance(CONFIG.playerAppearance),
        keyboardShortcuts: serializeKeyboardShortcutOverrides(
            CONFIG.keyboardShortcuts,
        ),
    };
}

export async function persistUserSettings() {
    return storageSet(USER_SETTINGS_KEY, getSerializableUserSettings());
}

const userSettingsChangeListeners = new Set();

export function subscribeToUserSettingsChanges(onChange) {
    if (typeof onChange === "function") {
        userSettingsChangeListeners.add(onChange);
    }

    if (STATE.userSettingsUnsubscribe) {
        return;
    }

    const handleValue = (nextValue) => {
        if (!nextValue || typeof nextValue !== "object") {
            return;
        }
        applyUserSettings(nextValue);
        userSettingsChangeListeners.forEach((listener) => {
            try {
                listener();
            } catch (_error) {}
        });
    };

    const host = getExternalHostApi();
    if (host && typeof host.subscribeStorageKey === "function") {
        STATE.userSettingsUnsubscribe = host.subscribeStorageKey(
            USER_SETTINGS_KEY,
            handleValue,
        );
        return;
    }

    try {
        if (typeof GM_addValueChangeListener === "function") {
            const listenerId = GM_addValueChangeListener(
                USER_SETTINGS_KEY,
                (_key, _oldValue, newValue, remote) => {
                    if (remote !== false) {
                        handleValue(newValue);
                    }
                },
            );
            STATE.userSettingsUnsubscribe = () => {
                if (typeof GM_removeValueChangeListener === "function") {
                    GM_removeValueChangeListener(listenerId);
                }
            };
        }
    } catch (_error) {}
}

export function getCardController(card) {
    return card && card.__bcampxController ? card.__bcampxController : null;
}

export function setCardController(card, controller) {
    if (card) {
        card.__bcampxController = controller || null;
    }
}

export function isFanWishlistPage() {
    return /\/wishlist\/?$/i.test(window.location.pathname || "");
}

let currentFanCollectionPageHref = "";
let currentFanCollectionPageMemo = false;

export function isCurrentFanCollectionPage() {
    const href = window.location.href || "";
    if (href !== currentFanCollectionPageHref) {
        currentFanCollectionPageHref = href;
        currentFanCollectionPageMemo = isBandcampFanCollectionPageUrl(href);
    }

    return currentFanCollectionPageMemo;
}

export function findFanCollectionActiveGrid() {
    const activeGridContainer = document.querySelector("#grids > .grid.active");
    if (activeGridContainer) {
        return findFanCollectionGridIn(activeGridContainer);
    }

    const activeTab = document.querySelector("li.active[data-grid-id][data-tab]");
    const activeGridId = cleanText(
        activeTab && activeTab.getAttribute("data-grid-id"),
    );
    if (activeGridId) {
        const activeTabGrid = document.querySelector(`#${CSS.escape(activeGridId)}`);
        if (activeTabGrid) {
            return findFanCollectionGridIn(activeTabGrid);
        }
    }

    const preferredGridId = isFanWishlistPage()
        ? "wishlist-grid"
        : "collection-grid";
    const preferredGrid = document.querySelector(`#${preferredGridId}`);
    if (preferredGrid) {
        const resolved = findFanCollectionGridIn(preferredGrid);
        if (resolved) {
            return resolved;
        }
    }

    const activeGrid = document.querySelector(".grid.active");
    return activeGrid ? findFanCollectionGridIn(activeGrid) : null;
}

function findFanCollectionGridIn(container) {
    if (!(container instanceof Element)) {
        return null;
    }

    const named = container.querySelector(
        [
            "#collection-search-items > .collection-grid",
            "#wishlist-search-items > .collection-grid",
            ".collection-grid",
            ".collection-list",
        ].join(", "),
    );
    if (named) {
        return named;
    }

    const item = container.querySelector(".collection-item-container");
    return item && item.parentElement ? item.parentElement : null;
}

export function isFanCollectionPage() {
    if (!isBandcampFanCollectionPageUrl(window.location.href)) {
        return false;
    }

    return Boolean(findFanCollectionActiveGrid());
}

export function resolveFanIdFromPageState(pagedataBlob, collectInfo = {}) {
    return (
        Number(
            (pagedataBlob &&
                pagedataBlob.identities &&
                pagedataBlob.identities.fan &&
                pagedataBlob.identities.fan.id) ||
                (pagedataBlob &&
                    pagedataBlob.fan_info &&
                    pagedataBlob.fan_info.fan_id) ||
                collectInfo.fan_id ||
                0,
        ) || 0
    );
}

export function isFeedPage() {
    return (
        /(^|\/)feed\/?$/.test(window.location.pathname) ||
        /\/feed\//.test(window.location.pathname)
    );
}

export function findArtistMusicSourceGrid() {
    const gridItem = document.querySelector(".music-grid-item");
    return (
        document.querySelector("#music-grid") ||
        document.querySelector(".music-grid") ||
        (gridItem ? gridItem.parentElement : null) ||
        null
    );
}

function getTralbumPathname() {
    const tralbumData =
        parseJsonAttribute(
            document.querySelector("[data-tralbum]"),
            "data-tralbum",
        ) || {};
    const tralbumUrl = cleanText(tralbumData.url || "");
    if (!tralbumUrl) {
        return "";
    }

    try {
        const path = new URL(tralbumUrl, window.location.href).pathname;
        return path.replace(/\/$/, "") || "/";
    } catch (_error) {
        return "";
    }
}

function isRootArtistMusicPath() {
    const tralbumPath = getTralbumPathname();
    if (!tralbumPath) {
        return true;
    }

    return tralbumPath === "/" || tralbumPath === "/music";
}

function hasArtistMusicBandEvidence() {
    const bandData =
        parseJsonAttribute(
            document.querySelector("[data-band]"),
            "data-band",
        ) || {};
    const bandUrl = cleanText(
        bandData.https_url || bandData.url || bandData.local_url || "",
    );

    if (
        bandData &&
        typeof bandData === "object" &&
        (bandData.has_public_tralbums ||
            bandData.has_tralbums ||
            bandData.is_label ||
            bandUrl)
    ) {
        return true;
    }

    return getTralbumPathname() === "/music";
}

function hasArtistMusicReleaseGrid() {
    const grid = findArtistMusicSourceGrid();
    if (!grid) {
        return false;
    }

    return Boolean(
        grid.querySelector(
            [
                ".music-grid-item",
                "[data-item-id^='album-']",
                "[data-item-id^='track-']",
                'a[href*="/album/"]',
                'a[href*="/track/"]',
            ].join(", "),
        ),
    );
}

export function isArtistMusicPage() {
    const path = window.location.pathname || "/";
    if (
        /\/(album|track|merch|community|fans|feed|artists|video|live)(\/|$)/.test(
            path,
        )
    ) {
        return false;
    }

    if (!(path === "/" || /(^|\/)(music|audio)\/?$/.test(path))) {
        return false;
    }

    if (path === "/" && !isRootArtistMusicPath()) {
        return false;
    }

    if (!hasArtistMusicBandEvidence()) {
        return false;
    }

    return hasArtistMusicReleaseGrid();
}

export function isFeedEnhancerPage() {
    return (
        isFeedPage() ||
        isArtistMusicPage() ||
        isBandcampFanCollectionPageUrl(window.location.href)
    );
}

export function isCheckoutPage(
    locationObj = window.location,
    doc = document,
) {
    const pathname = String((locationObj && locationObj.pathname) || "");
    if (!/^\/cart\/checkout\/?$/i.test(pathname)) {
        return false;
    }

    return Boolean(doc && doc.querySelector("#checkout[data-blob]"));
}

export function isReleasePage(
    locationObj = window.location,
    doc = document,
) {
    return (
        /\/(?:album|track)\//.test(
            String((locationObj && locationObj.pathname) || ""),
        ) || Boolean(doc && doc.querySelector("[data-tralbum]"))
    );
}

export function getEnhancerPageKind() {
    if (isFeedPage()) {
        return "feed";
    }

    if (isArtistMusicPage()) {
        return "artist-music";
    }

    if (isFanCollectionPage()) {
        return isFanWishlistPage() ? "fan-wishlist" : "fan-collection";
    }

    if (isBandcampFanCollectionPageUrl(window.location.href)) {
        return "fan-other";
    }

    if (isCheckoutPage()) {
        return "checkout";
    }

    if (isReleasePage()) {
        return "release";
    }

    return "other";
}

const feedPreviewCache = {
    tracks: null,
    trackMap: null,
};

export function getFeedPreviewTracks() {
    if (Array.isArray(feedPreviewCache.tracks)) {
        return feedPreviewCache.tracks;
    }

    const blob =
        parseJsonAttribute(document.querySelector("#pagedata"), "data-blob") ||
        {};
    feedPreviewCache.tracks = Array.isArray(blob.track_list)
        ? blob.track_list
        : [];
    return feedPreviewCache.tracks;
}

export function getFeedPreviewTrackMap() {
    if (feedPreviewCache.trackMap instanceof Map) {
        return feedPreviewCache.trackMap;
    }

    feedPreviewCache.trackMap = new Map();
    getFeedPreviewTracks().forEach((track) => {
        const trackId = cleanText(track && track.track_id);
        if (trackId) {
            feedPreviewCache.trackMap.set(trackId, track);
        }
    });
    return feedPreviewCache.trackMap;
}
