#!/usr/bin/env node

// Unit tests for:
// - Item 4: Player DOM hot paths (hidden waypoint skip, exact track button sync)
// - Item 5: sameTrack detection while loading & all-surface expired stream recovery
// - Item 6: Cached native collection unavailable lookup & cached tag search table

import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";

const domWindow = new Window({
    url: "https://bandcamp.com/fixture-fan/feed",
});
globalThis.window = domWindow;
globalThis.document = domWindow.document;
globalThis.DOMParser = domWindow.DOMParser;
globalThis.Node = domWindow.Node;
globalThis.Element = domWindow.Element;
globalThis.HTMLElement = domWindow.HTMLElement;
globalThis.HTMLAudioElement = domWindow.HTMLAudioElement;
globalThis.HTMLMediaElement = domWindow.HTMLMediaElement;
globalThis.CSS = {
    escape: (value) =>
        String(value).replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1"),
};
test.after(() => domWindow.happyDOM.close());

const storageMap = new Map();
const hostRequests = [];
let mockHtmlResponder = async () => "";

globalThis.__BCAMPX_HOST__ = {
    requestHtml: async (url) => {
        hostRequests.push(url);
        return mockHtmlResponder(url);
    },
    storageGet: async (key, fallback) =>
        storageMap.has(key) ? storageMap.get(key) : fallback,
    storageGetByPrefix: async (prefix) => {
        const out = {};
        for (const [key, value] of storageMap.entries()) {
            if (key.startsWith(prefix)) {
                out[key] = value;
            }
        }
        return out;
    },
    storageSet: async (key, value) => {
        storageMap.set(key, value);
    },
    storageRemove: async (key) => {
        storageMap.delete(key);
    },
    storageRemoveMany: async (keys) => {
        (keys || []).forEach((key) => storageMap.delete(key));
    },
};

const { STATE } = await import("../../src/state.js");
const { isNativeCollectionItemUnavailable } = await import(
    "../../src/data/fan-collection-data.js"
);
const { cacheReleaseTags, getTagTralbumKey } = await import(
    "../../src/data/tag-index-storage.js"
);
const { findFanTagSearchMatches } = await import("../../src/data/tag-index.js");
const {
    isSameAudioStream,
    playTrackForCard,
    setupSharedAudio,
    shouldAttemptExpiredStreamRecovery,
} = await import("../../src/features/player/player.js");

function flushFrames() {
    return new Promise((resolve) => setTimeout(resolve, 40));
}

function buildFreshReleaseHtml(streamUrl) {
    const tralbum = {
        current: {
            id: 9001,
            type: "album",
            band_id: 501,
            title: "Recovered Album",
            release_date: "2025-05-01",
        },
        album_title: "Recovered Album",
        artist: "Recovered Artist",
        trackinfo: [
            {
                title: "Track Alpha",
                track_id: 7001,
                duration: 180,
                file: { "mp3-128": streamUrl },
            },
            {
                title: "Track Beta",
                track_id: 7002,
                duration: 200,
                file: { "mp3-128": `${streamUrl}?track=2` },
            },
        ],
    };
    return `<!DOCTYPE html><html><body>
        <div data-tralbum='${JSON.stringify(tralbum)}'></div>
    </body></html>`;
}

test("isSameAudioStream matches loading audio via src attribute and rejects errored/forceReload streams", () => {
    const loadingAudio = {
        currentSrc: "",
        src: "https://t4.bcbits.com/stream/abc.mp3",
        error: null,
        getAttribute: (name) =>
            name === "src" ? "https://t4.bcbits.com/stream/abc.mp3" : null,
    };
    assert.equal(
        isSameAudioStream(loadingAudio, "https://t4.bcbits.com/stream/abc.mp3"),
        true,
    );
    assert.equal(
        isSameAudioStream(loadingAudio, "https://t4.bcbits.com/stream/abc.mp3", {
            forceReload: true,
        }),
        false,
    );
    assert.equal(
        isSameAudioStream(
            { ...loadingAudio, error: { code: 4 } },
            "https://t4.bcbits.com/stream/abc.mp3",
        ),
        false,
    );
    assert.equal(
        isSameAudioStream(loadingAudio, "https://t4.bcbits.com/stream/other.mp3"),
        false,
    );
    // Two different releases/tracks sharing the same stream URL must not toggle-pause each other.
    assert.equal(
        isSameAudioStream(loadingAudio, "https://t4.bcbits.com/stream/abc.mp3", {
            releaseUrl: "https://a.bandcamp.com/album/two",
            activeReleaseUrl: "https://a.bandcamp.com/album/one",
        }),
        false,
    );
    assert.equal(
        isSameAudioStream(loadingAudio, "https://t4.bcbits.com/stream/abc.mp3", {
            trackId: "200",
            activeTrackId: "100",
        }),
        false,
    );
});

test("shouldAttemptExpiredStreamRecovery skips recently fetched data, unavailable releases, and retries", () => {
    const now = 1_700_000_000_000;
    const streamUrl = "https://t4.bcbits.com/stream/check-guard.mp3";

    // Brand-new fetch (< 60s old): do not refetch.
    assert.equal(
        shouldAttemptExpiredStreamRecovery(
            { url: "https://artist.bandcamp.com/album/a", fetchedAt: now - 5_000 },
            streamUrl,
            {},
            now,
        ),
        false,
    );

    // Aged cached release (> 60s old): eligible for expired-stream recovery.
    assert.equal(
        shouldAttemptExpiredStreamRecovery(
            {
                url: "https://artist.bandcamp.com/album/a",
                fetchedAt: now - 120_000,
            },
            streamUrl,
            {},
            now,
        ),
        true,
    );

    // DOM snapshot without fetchedAt: eligible for recovery.
    assert.equal(
        shouldAttemptExpiredStreamRecovery(
            { url: "https://artist.bandcamp.com/album/a" },
            streamUrl,
            {},
            now,
        ),
        true,
    );

    // Already attempted: never loop.
    assert.equal(
        shouldAttemptExpiredStreamRecovery(
            {
                url: "https://artist.bandcamp.com/album/a",
                fetchedAt: now - 120_000,
            },
            streamUrl,
            { recoveryAttempted: true },
            now,
        ),
        false,
    );

    // Known unavailable release: never refetch.
    STATE.unavailableReleaseUrls.add("https://artist.bandcamp.com/album/gone");
    assert.equal(
        shouldAttemptExpiredStreamRecovery(
            {
                url: "https://artist.bandcamp.com/album/gone",
                fetchedAt: now - 120_000,
            },
            streamUrl,
            { releaseUrl: "https://artist.bandcamp.com/album/gone" },
            now,
        ),
        false,
    );
    STATE.unavailableReleaseUrls.delete(
        "https://artist.bandcamp.com/album/gone",
    );
});

test("hidden #track_play_waypoint skips DOM writes and expired feed track auto-recovers with fresh stream", async () => {
    document.body.innerHTML = `
        <div id="track_play_waypoint" style="display: none;">
            <img src="https://example.com/initial.jpg" />
            <span class="waypoint-header-now">initial</span>
            <span class="waypoint-item-title">initial-title</span>
            <span class="waypoint-artist-title">initial-artist</span>
        </div>
        <ol class="stories">
            <li class="story">
                <a href="https://artist.bandcamp.com/album/recovered">Recovered Album</a>
                <div class="bcampx">
                    <button type="button" class="bcampx__track-link"
                        data-track-id="7001"
                        data-stream-url="https://t4.bcbits.com/stream/expired-7001.mp3">Track Alpha</button>
                </div>
            </li>
        </ol>
    `;

    hostRequests.length = 0;
    const freshStreamUrl = "https://t4.bcbits.com/stream/fresh-7001.mp3";
    mockHtmlResponder = async () => buildFreshReleaseHtml(freshStreamUrl);

    setupSharedAudio();
    // Play triggers on the shared audio created inside setupSharedAudio().
    // Patch HTMLMediaElement.prototype.play to reject on the expired URL and resolve on the fresh URL.
    const playCalls = [];
    const originalPlay = domWindow.HTMLMediaElement.prototype.play;
    domWindow.HTMLMediaElement.prototype.play = function mockPlay() {
        const src = this.getAttribute("src") || this.src || "";
        playCalls.push(src);
        if (src.includes("expired-7001")) {
            const err = new Error("Expired 410 stream");
            err.name = "NotSupportedError";
            return Promise.reject(err);
        }
        return Promise.resolve();
    };

    try {
        const card = document.querySelector("li.story");
        const button = card.querySelector(".bcampx__track-link");
        const controller = {
            data: {
                url: "https://artist.bandcamp.com/album/recovered",
                title: "Recovered Album",
                artist: "Recovered Artist",
                artUrl: "https://example.com/new-art.jpg",
                fetchedAt: Date.now() - 2 * 60 * 60 * 1000,
                tracks: [
                    {
                        title: "Track Alpha",
                        trackId: "7001",
                        streamUrl: "https://t4.bcbits.com/stream/expired-7001.mp3",
                    },
                ],
            },
            loaded: true,
        };
        card.__bcampxController = controller;

        playTrackForCard(
            card,
            button,
            controller.data.tracks[0],
            controller.data,
            "https://artist.bandcamp.com/album/recovered",
        );

        await flushFrames();

        // Item 4: Hidden waypoint must remain untouched (no image src or text writes).
        const waypointImg = document.querySelector("#track_play_waypoint img");
        const waypointTitle = document.querySelector(
            "#track_play_waypoint .waypoint-item-title",
        );
        assert.equal(
            waypointImg.getAttribute("src"),
            "https://example.com/initial.jpg",
        );
        assert.equal(waypointTitle.textContent, "initial-title");

        // Item 5: Expired stream triggered exactly one fresh fetch and replayed with fresh stream.
        assert.deepEqual(hostRequests, [
            "https://artist.bandcamp.com/album/recovered",
        ]);
        assert.deepEqual(playCalls, [
            "https://t4.bcbits.com/stream/expired-7001.mp3",
            freshStreamUrl,
        ]);
        assert.equal(button.dataset.streamUrl, freshStreamUrl);
        assert.equal(controller.data.tracks[0].streamUrl, freshStreamUrl);
        assert.equal(
            button.classList.contains("bcampx__track-link--active"),
            true,
        );
    } finally {
        domWindow.HTMLMediaElement.prototype.play = originalPlay;
    }
});

test("isNativeCollectionItemUnavailable caches collection lookup by id and tracks new items", () => {
    document.body.innerHTML = `
        <ol class="collection-grid">
            <li class="collection-item-container" data-itemid="101" data-tralbumid="201">
                <a class="item-link" href="https://band.bandcamp.com/album/live">Live Album</a>
            </li>
            <li class="collection-item-container" data-itemid="102" data-tralbumid="202">
                <span class="item-title">Hidden Release</span>
                <span class="redownload-item"><a href="https://bandcamp.com/download?id=102">download</a></span>
            </li>
        </ol>
    `;

    let querySelectorCalls = 0;
    const origQuerySelector = document.querySelector.bind(document);
    document.querySelector = (...args) => {
        querySelectorCalls += 1;
        return origQuerySelector(...args);
    };

    try {
        assert.equal(isNativeCollectionItemUnavailable({ itemId: 101 }), false);
        assert.equal(isNativeCollectionItemUnavailable({ itemId: 102 }), true);
        assert.equal(isNativeCollectionItemUnavailable({ tralbumId: 202 }), true);
        assert.equal(isNativeCollectionItemUnavailable({ itemId: 999 }), false);
        // Zero document.querySelector scans needed thanks to indexed lookup cache.
        assert.equal(querySelectorCalls, 0);

        // Appending a new hidden item synchronously invalidates the count check immediately.
        const added = document.createElement("li");
        added.className = "collection-item-container";
        added.setAttribute("data-itemid", "103");
        added.innerHTML = `<span class="item-title">Newly Hidden</span>`;
        origQuerySelector(".collection-grid").appendChild(added);

        assert.equal(isNativeCollectionItemUnavailable({ itemId: 103 }), true);
        assert.equal(querySelectorCalls, 0);
    } finally {
        document.querySelector = origQuerySelector;
    }
});

test("findFanTagSearchMatches uses pre-normalized table cache and invalidates on cacheReleaseTags updates", async () => {
    storageMap.clear();
    STATE.releaseTagCacheInitialized = true;
    STATE.releaseTagCache = {};
    STATE.releaseTagPendingWrites = new Map();
    STATE.fanTagIndexCache = new Map();

    const fanId = 777;
    const index = {
        items: [
            {
                id: "album:1",
                url: "https://a.bandcamp.com/album/one",
                title: "One",
                artist: "Artist A",
                tralbumType: "album",
                tralbumId: 1,
            },
            {
                id: "album:2",
                url: "https://b.bandcamp.com/album/two",
                title: "Two",
                artist: "Artist B",
                tralbumType: "album",
                tralbumId: 2,
            },
            {
                id: "album:3",
                url: "https://c.bandcamp.com/album/three",
                title: "Three",
                artist: "Artist C",
                tralbumType: "album",
                tralbumId: 3,
            },
        ],
        token: "",
        itemsComplete: true,
        itemsUpdatedAt: Date.now(),
        failures: {},
        refreshSeen: [],
    };
    STATE.fanTagIndexCache.set(`${fanId}:collection`, index);

    cacheReleaseTags(getTagTralbumKey("album", 1), ["ambient", "deep dub techno"]);
    cacheReleaseTags(getTagTralbumKey("album", 2), ["dub techno", "minimal"]);

    // Exact match ranks ahead of partial match.
    const first = await findFanTagSearchMatches(fanId, "collection", "dub techno");
    assert.deepEqual(
        first.map((entry) => ({
            id: entry.item.id,
            exact: entry.exact,
        })),
        [
            { id: "album:2", exact: true },
            { id: "album:1", exact: false },
        ],
    );

    // Multi-token across distinct tags on the same release.
    const crossTag = await findFanTagSearchMatches(
        fanId,
        "collection",
        "ambient techno",
    );
    assert.deepEqual(
        crossTag.map((entry) => entry.item.id),
        ["album:1"],
    );

    // Adding tags for album:3 must invalidate the cached search table immediately.
    cacheReleaseTags(getTagTralbumKey("album", 3), ["dub techno", "berlin"]);
    const afterUpdate = await findFanTagSearchMatches(
        fanId,
        "collection",
        "dub techno",
    );
    assert.equal(afterUpdate.length, 3);
    assert.equal(
        afterUpdate.some((entry) => entry.item.id === "album:3" && entry.exact),
        true,
    );
});
