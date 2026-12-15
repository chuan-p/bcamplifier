#!/usr/bin/env node

// Unit tests for direct HTTP wishlist actions, in-memory crumb reuse,
// idempotent desiredActive handling, custom-domain permission gating,
// and automatic fallback to the hidden helper iframe.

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
test.after(() => domWindow.happyDOM.close());

function buildReleaseHtml({
    fanId = 42,
    itemId = 321,
    bandId = 654,
    itemType = "album",
    isWishlisted = false,
    collectCrumb = "crumb-collect-1",
    uncollectCrumb = "crumb-uncollect-1",
} = {}) {
    const pagedata = fanId
        ? {
              identities: { fan: { id: fanId } },
              fan_tralbum_data: { is_wishlisted: isWishlisted },
          }
        : {};
    const crumbs = {
        ...(collectCrumb ? { collect_item_cb: collectCrumb } : {}),
        ...(uncollectCrumb ? { uncollect_item_cb: uncollectCrumb } : {}),
    };
    return `<!DOCTYPE html><html><body>
  <div id="pagedata" data-blob='${JSON.stringify(pagedata)}'></div>
  <script id="js-crumbs-data" data-crumbs='${JSON.stringify(crumbs)}'></script>
  <div data-tralbum-collect-info='${JSON.stringify({
      is_collected: isWishlisted,
      collect_item_id: itemId,
      collect_item_type: itemType,
      collect_band_id: bandId,
  })}'></div>
  <div data-tralbum='${JSON.stringify({
      current: {
          id: itemId,
          type: itemType,
          band_id: bandId,
          title: "Direct Wishlist Album",
          release_date: "2025-05-01",
      },
      album_title: "Direct Wishlist Album",
      artist: "Direct Artist",
      trackinfo: [
          {
              title: "Track One",
              track_id: 111,
              duration: 180,
              file: { "mp3-128": "https://t4.bcbits.com/stream/111.mp3" },
          },
      ],
  })}'></div>
</body></html>`;
}

const mockState = {
    htmlRequests: [],
    jsonRequests: [],
    htmlResponder: async () => buildReleaseHtml(),
    jsonResponder: async () => ({ ok: true }),
    grantedCustomDomains: new Set(),
    storage: new Map(),
};

globalThis.__BCAMPX_HOST__ = {
    kind: "webextension",
    requestHtml: async (url, options) => {
        mockState.htmlRequests.push({ url, options });
        return mockState.htmlResponder(url, options);
    },
    requestJson: async (url, options) => {
        mockState.jsonRequests.push({ url, options });
        return mockState.jsonResponder(url, options);
    },
    hasHostPermission: (url) => mockState.grantedCustomDomains.has(url),
    storageGet: async (key, fallback) =>
        mockState.storage.has(key) ? mockState.storage.get(key) : fallback,
    storageSet: async (key, value) => {
        mockState.storage.set(key, value);
    },
    storageRemove: async (key) => {
        mockState.storage.delete(key);
    },
    storageRemoveMany: async (keys) => {
        for (const key of keys || []) {
            mockState.storage.delete(key);
        }
    },
};

const { getReleaseData } = await import("../../src/data/release-data.js");
const {
    canPerformWishlistAction,
    requestWishlistAction,
} = await import("../../src/features/release/track-actions.js");

function resetMocks() {
    mockState.htmlRequests = [];
    mockState.jsonRequests = [];
    mockState.grantedCustomDomains.clear();
    mockState.storage.clear();
    document.body.innerHTML = "";
}

test("reuses in-memory crumb from recent release load for 0-GET direct wishlist POST and reverse toggle", async () => {
    resetMocks();
    const releaseUrl = "https://direct.bandcamp.com/album/cached-crumb";
    mockState.htmlResponder = async () =>
        buildReleaseHtml({
            isWishlisted: false,
            collectCrumb: "fresh-collect",
            uncollectCrumb: "fresh-uncollect",
        });
    mockState.jsonResponder = async () => ({ ok: true });

    await getReleaseData(releaseUrl);
    assert.equal(mockState.htmlRequests.length, 1);

    const btn = document.createElement("button");
    btn.className = "bcampx__track-action";
    btn.textContent = "wish";

    const addResult = await requestWishlistAction(releaseUrl, btn);
    assert.equal(addResult.ok, true);
    assert.equal(addResult.active, true);
    assert.equal(mockState.htmlRequests.length, 1, "no extra GET needed");
    assert.equal(mockState.jsonRequests.length, 1);
    assert.equal(
        mockState.jsonRequests[0].url,
        "https://direct.bandcamp.com/collect_item_cb",
    );
    assert.equal(
        mockState.jsonRequests[0].options.headers["X-Requested-With"],
        "XMLHttpRequest",
    );
    const addParams = new URLSearchParams(mockState.jsonRequests[0].options.data);
    assert.equal(addParams.get("fan_id"), "42");
    assert.equal(addParams.get("item_id"), "321");
    assert.equal(addParams.get("item_type"), "album");
    assert.equal(addParams.get("band_id"), "654");
    assert.equal(addParams.get("crumb"), "fresh-collect");
    assert.equal(document.querySelectorAll("iframe.bcampx__track-action-frame").length, 0);

    // Immediate undo reuses the uncollect crumb still held in memory (still 0 extra GETs).
    const removeResult = await requestWishlistAction(releaseUrl, btn, {
        desiredActive: false,
    });
    assert.equal(removeResult.ok, true);
    assert.equal(removeResult.active, false);
    assert.equal(mockState.htmlRequests.length, 1);
    assert.equal(mockState.jsonRequests.length, 2);
    assert.equal(
        mockState.jsonRequests[1].url,
        "https://direct.bandcamp.com/uncollect_item_cb",
    );
    const removeParams = new URLSearchParams(
        mockState.jsonRequests[1].options.data,
    );
    assert.equal(removeParams.get("crumb"), "fresh-uncollect");
});

test("fetches release HTML directly for cold track URL and honors idempotent desiredActive", async () => {
    resetMocks();
    const trackUrl = "https://direct.bandcamp.com/track/cold-track";
    mockState.htmlResponder = async () =>
        buildReleaseHtml({
            itemId: 777,
            bandId: 888,
            itemType: "t",
            isWishlisted: true,
            collectCrumb: "c1",
            uncollectCrumb: "u1",
        });

    const btn = document.createElement("button");
    btn.className = "bcampx__track-action";
    btn.textContent = "wish";

    // Already wishlisted and caller wants active=true -> idempotent noop (0 POSTs).
    const noopResult = await requestWishlistAction(trackUrl, btn, {
        desiredActive: true,
    });
    assert.equal(noopResult.ok, true);
    assert.equal(noopResult.active, true);
    assert.equal(mockState.htmlRequests.length, 1);
    assert.equal(mockState.jsonRequests.length, 0);

    // Caller wants active=false -> sends uncollect POST with normalized item_type="track".
    const uncollectResult = await requestWishlistAction(trackUrl, btn, {
        desiredActive: false,
    });
    assert.equal(uncollectResult.ok, true);
    assert.equal(uncollectResult.active, false);
    assert.equal(mockState.jsonRequests.length, 1);
    assert.equal(
        mockState.jsonRequests[0].url,
        "https://direct.bandcamp.com/uncollect_item_cb",
    );
    const params = new URLSearchParams(mockState.jsonRequests[0].options.data);
    assert.equal(params.get("item_type"), "track");
    assert.equal(params.get("crumb"), "u1");
});

test("falls back to hidden helper iframe when direct fetch lacks signed-in session (e.g. Firefox containers)", async () => {
    resetMocks();
    const releaseUrl = "https://container.bandcamp.com/album/private-jar";
    // Simulate anonymous response when background omits container cookies.
    mockState.htmlResponder = async () => buildReleaseHtml({ fanId: 0 });

    const btn = document.createElement("button");
    btn.className = "bcampx__track-action";
    btn.textContent = "wish";

    const pending = requestWishlistAction(releaseUrl, btn, {
        desiredActive: true,
    });

    // Wait a tick for the direct GET to reject and the fallback iframe to mount.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const iframe = document.querySelector("iframe.bcampx__track-action-frame");
    assert.ok(iframe, "fallback helper iframe should be mounted");
    const hashParams = new URLSearchParams(new URL(iframe.src).hash.slice(1));
    assert.equal(hashParams.get("bcampx-helper"), "wishlist");
    assert.equal(hashParams.get("bcampx-desired-active"), "1");
    const requestId = hashParams.get("bcampx-request");
    assert.ok(requestId);

    // Simulate helper postMessage completion.
    domWindow.dispatchEvent(
        new domWindow.MessageEvent("message", {
            origin: "https://container.bandcamp.com",
            data: {
                type: "bcampx-track-action-result",
                action: "wishlist",
                requestId,
                ok: true,
                active: true,
                statusText: "Saved",
            },
        }),
    );

    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(result.active, true);
    assert.equal(document.querySelectorAll("iframe.bcampx__track-action-frame").length, 0);
});

test("enables direct wishlist on custom domains once host permission is granted", async () => {
    resetMocks();
    const customUrl = "https://music.example.org/album/custom-release";
    assert.equal(canPerformWishlistAction(customUrl), false);

    mockState.grantedCustomDomains.add(customUrl);
    assert.equal(canPerformWishlistAction(customUrl), true);

    mockState.htmlResponder = async () =>
        buildReleaseHtml({
            itemId: 909,
            bandId: 101,
            isWishlisted: false,
            collectCrumb: "custom-crumb",
        });
    mockState.jsonResponder = async () => ({ ok: true });

    const btn = document.createElement("button");
    btn.className = "bcampx__track-action";
    btn.textContent = "wish";

    const result = await requestWishlistAction(customUrl, btn);
    assert.equal(result.ok, true);
    assert.equal(result.active, true);
    assert.equal(
        mockState.jsonRequests[0].url,
        "https://music.example.org/collect_item_cb",
    );
});
