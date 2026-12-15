import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { STATE, VIEW_TOGGLE_GUIDE_KEY } from "../../src/state.js";
import { isCacheStorageKey } from "../../src/utils/storage.js";
import {
    computeViewToggleGuidePlacement,
    markViewToggleGuideSeen,
    maybeShowViewToggleGuide,
    normalizeViewToggleGuideState,
    repositionViewToggleGuide,
    resolveViewToggleGuideBucket,
    shouldShowViewToggleGuide,
    suspendViewToggleGuide,
} from "../../src/features/feed/view-toggle-guide.js";

function withDom(fn) {
    const win = new Window({ url: "https://testartist.bandcamp.com/music" });
    const prev = {
        window: globalThis.window,
        document: globalThis.document,
        Element: globalThis.Element,
        HTMLElement: globalThis.HTMLElement,
        Node: globalThis.Node,
        Event: globalThis.Event,
        KeyboardEvent: globalThis.KeyboardEvent,
        host: globalThis.__BCAMPX_HOST__,
        viewToggleGuideUnsubscribe: STATE.viewToggleGuideUnsubscribe,
    };

    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.Element = win.Element;
    globalThis.HTMLElement = win.HTMLElement;
    globalThis.Node = win.Node;
    globalThis.Event = win.Event;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    STATE.viewToggleGuideUnsubscribe = null;

    const cleanup = () => {
        suspendViewToggleGuide();
        if (typeof STATE.viewToggleGuideUnsubscribe === "function") {
            STATE.viewToggleGuideUnsubscribe();
        }
        STATE.viewToggleGuideUnsubscribe = prev.viewToggleGuideUnsubscribe;
        globalThis.__BCAMPX_HOST__ = prev.host;
        globalThis.window = prev.window;
        globalThis.document = prev.document;
        globalThis.Element = prev.Element;
        globalThis.HTMLElement = prev.HTMLElement;
        globalThis.Node = prev.Node;
        globalThis.Event = prev.Event;
        globalThis.KeyboardEvent = prev.KeyboardEvent;
        win.close();
    };

    try {
        const result = fn(win);
        if (result && typeof result.then === "function") {
            return result.finally(cleanup);
        }
        cleanup();
        return result;
    } catch (error) {
        cleanup();
        throw error;
    }
}

function createFakeHost(initialStorage = {}) {
    const store = new Map(Object.entries(initialStorage));
    const listeners = new Map();
    return {
        store,
        api: {
            storageGet: async (key, fallback = null) =>
                store.has(key) ? store.get(key) : fallback,
            storageSet: async (key, value) => {
                store.set(key, value);
                return true;
            },
            subscribeStorageKey: (key, callback) => {
                if (!listeners.has(key)) {
                    listeners.set(key, new Set());
                }
                listeners.get(key).add(callback);
                return () => {
                    listeners.get(key)?.delete(callback);
                };
            },
        },
        emitRemoteChange(key, value) {
            store.set(key, value);
            listeners.get(key)?.forEach((cb) => cb(value));
        },
    };
}

function createMockToggle(win, rect = { left: 820, top: 180, width: 48, height: 22 }) {
    const toggle = win.document.createElement("div");
    toggle.className = "bcampx-label-feed-toggle";
    let currentRect = {
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
    };
    toggle.getBoundingClientRect = () => currentRect;
    toggle.setMockRect = (next) => {
        currentRect = {
            ...next,
            right: next.left + next.width,
            bottom: next.top + next.height,
        };
    };
    win.document.body.appendChild(toggle);
    return toggle;
}

test("view toggle guide storage key is preserved when clearing cache", () => {
    assert.equal(isCacheStorageKey(VIEW_TOGGLE_GUIDE_KEY), false);
});

test("view toggle guide pure bucket resolution, normalization, and eligibility", () => {
    assert.equal(resolveViewToggleGuideBucket("artist-music"), "artistMusic");
    assert.equal(resolveViewToggleGuideBucket("fan-collection"), "fanCollection");
    assert.equal(resolveViewToggleGuideBucket("fan-wishlist"), "fanCollection");
    assert.equal(resolveViewToggleGuideBucket("fan-other"), "");
    assert.equal(resolveViewToggleGuideBucket(""), "");

    assert.deepEqual(normalizeViewToggleGuideState(null), {
        artistMusic: false,
        fanCollection: false,
    });
    assert.deepEqual(
        normalizeViewToggleGuideState({ artistMusic: 1, fanCollection: 0 }),
        { artistMusic: true, fanCollection: false },
    );

    assert.equal(shouldShowViewToggleGuide(null, "artist-music"), true);
    assert.equal(shouldShowViewToggleGuide(null, "fan-collection"), true);
    assert.equal(shouldShowViewToggleGuide(null, "fan-wishlist"), true);
    assert.equal(
        shouldShowViewToggleGuide({ artistMusic: true }, "artist-music"),
        false,
    );
    assert.equal(
        shouldShowViewToggleGuide({ artistMusic: true }, "fan-collection"),
        true,
    );
    assert.equal(
        shouldShowViewToggleGuide({ fanCollection: true }, "fan-wishlist"),
        false,
    );
});

test("computeViewToggleGuidePlacement clamps to viewport, points arrow, and flips above near bottom", () => {
    // Near right edge (e.g. #band-navbar on artist page) -> opens below, clamps right, arrow tracks toggle center
    const rightNavbar = computeViewToggleGuidePlacement(
        { left: 960, top: 140, width: 48, height: 22 },
        { width: 248, height: 36 },
        { width: 1024, height: 768 },
    );
    assert.equal(rightNavbar.visible, true);
    assert.equal(rightNavbar.placement, "below");
    assert.equal(rightNavbar.top, 170);
    assert.equal(rightNavbar.left, 1024 - 12 - 248);
    assert.equal(rightNavbar.arrowLeft, 984 - rightNavbar.left);

    // Near bottom-left edge (floating fallback toggle) -> flips above, clamps left
    const bottomFloating = computeViewToggleGuidePlacement(
        { left: 14, top: 732, width: 48, height: 22 },
        { width: 248, height: 36 },
        { width: 1024, height: 768 },
    );
    assert.equal(bottomFloating.visible, true);
    assert.equal(bottomFloating.placement, "above");
    assert.equal(bottomFloating.left, 12);
    assert.equal(bottomFloating.top, 732 - 8 - 36);
    assert.equal(bottomFloating.arrowLeft, 38 - 12);

    // Off-screen or zero-size toggle -> hidden
    assert.deepEqual(
        computeViewToggleGuidePlacement(
            { left: 100, top: -40, width: 48, height: 22 },
            { width: 248, height: 36 },
            { width: 1024, height: 768 },
        ),
        { visible: false },
    );
    assert.deepEqual(
        computeViewToggleGuidePlacement(
            { left: 100, top: 100, width: 0, height: 0 },
            { width: 248, height: 36 },
            { width: 1024, height: 768 },
        ),
        { visible: false },
    );
});

test("view toggle guide shows independently per page type, repositions, suspends, and persists dismissal", async () => {
    await withDom(async (win) => {
        const fakeHost = createFakeHost();
        globalThis.__BCAMPX_HOST__ = fakeHost.api;

        const artistToggle = createMockToggle(win, {
            left: 820,
            top: 180,
            width: 48,
            height: 22,
        });

        await maybeShowViewToggleGuide({
            toggleNode: artistToggle,
            feedKind: "artist-music",
            delayMs: 0,
        });

        const host = win.document.getElementById("bcampx-view-toggle-guide-host");
        assert.ok(host, "guide shadow host should mount");
        const bubble = host.shadowRoot.querySelector(".bcampx-view-toggle-guide");
        assert.equal(bubble.hidden, false);
        assert.equal(
            artistToggle.classList.contains("bcampx-label-feed-toggle--guided"),
            true,
        );
        const initialTop = bubble.style.top;

        // Moving the toggle updates the bubble position
        artistToggle.setMockRect({ left: 820, top: 240, width: 48, height: 22 });
        assert.equal(repositionViewToggleGuide(), true);
        assert.notEqual(bubble.style.top, initialTop);

        // Clicking "Got it" dismisses and persists only artistMusic
        const confirmBtn = host.shadowRoot.querySelector(
            ".bcampx-view-toggle-guide__confirm",
        );
        confirmBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(bubble.hidden, true);
        assert.equal(
            artistToggle.classList.contains("bcampx-label-feed-toggle--guided"),
            false,
        );
        assert.deepEqual(fakeHost.store.get(VIEW_TOGGLE_GUIDE_KEY), {
            artistMusic: true,
            fanCollection: false,
        });

        // Re-visiting artist-music stays hidden
        await maybeShowViewToggleGuide({
            toggleNode: artistToggle,
            feedKind: "artist-music",
            delayMs: 0,
        });
        assert.equal(bubble.hidden, true);

        // Visiting user collection still shows once
        const collectionToggle = createMockToggle(win, {
            left: 160,
            top: 260,
            width: 48,
            height: 22,
        });
        await maybeShowViewToggleGuide({
            toggleNode: collectionToggle,
            feedKind: "fan-collection",
            delayMs: 0,
        });
        assert.equal(bubble.hidden, false);
        assert.equal(
            collectionToggle.classList.contains("bcampx-label-feed-toggle--guided"),
            true,
        );

        // Suspending (e.g. switching to Following tab) hides temporarily without marking seen
        suspendViewToggleGuide();
        assert.equal(bubble.hidden, true);
        assert.equal(
            collectionToggle.classList.contains("bcampx-label-feed-toggle--guided"),
            false,
        );
        assert.deepEqual(fakeHost.store.get(VIEW_TOGGLE_GUIDE_KEY), {
            artistMusic: true,
            fanCollection: false,
        });

        // Returning to Wishlist shows it again
        await maybeShowViewToggleGuide({
            toggleNode: collectionToggle,
            feedKind: "fan-wishlist",
            delayMs: 0,
        });
        assert.equal(bubble.hidden, false);

        // Marking seen (e.g. user clicked the toggle itself) persists fanCollection
        await markViewToggleGuideSeen("fan-wishlist");
        assert.equal(bubble.hidden, true);
        assert.deepEqual(fakeHost.store.get(VIEW_TOGGLE_GUIDE_KEY), {
            artistMusic: true,
            fanCollection: true,
        });
    });
});

test("view toggle guide hides on Escape and on cross-tab resolution", async () => {
    await withDom(async (win) => {
        const fakeHost = createFakeHost();
        globalThis.__BCAMPX_HOST__ = fakeHost.api;

        const toggle = createMockToggle(win);
        await maybeShowViewToggleGuide({
            toggleNode: toggle,
            feedKind: "artist-music",
            delayMs: 0,
        });

        const host = win.document.getElementById("bcampx-view-toggle-guide-host");
        const bubble = host.shadowRoot.querySelector(".bcampx-view-toggle-guide");
        assert.equal(bubble.hidden, false);

        // Cross-tab update marks artistMusic seen -> live bubble hides immediately
        fakeHost.emitRemoteChange(VIEW_TOGGLE_GUIDE_KEY, {
            artistMusic: true,
            fanCollection: false,
        });
        assert.equal(bubble.hidden, true);

        // Now show fan-collection and dismiss via Escape key
        await maybeShowViewToggleGuide({
            toggleNode: toggle,
            feedKind: "fan-collection",
            delayMs: 0,
        });
        assert.equal(bubble.hidden, false);

        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(bubble.hidden, true);
        assert.deepEqual(fakeHost.store.get(VIEW_TOGGLE_GUIDE_KEY), {
            artistMusic: true,
            fanCollection: true,
        });
    });
});
