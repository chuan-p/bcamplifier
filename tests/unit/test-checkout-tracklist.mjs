#!/usr/bin/env node

import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { mountCheckoutItemRemoval } from "../../src/features/checkout/checkout-item-removal.js";
import {
    CHECKOUT_AUTO_EXPAND_COUNT,
    CHECKOUT_INITIAL_VISIBLE_TRACKS,
} from "../../src/features/checkout/checkout-tracklist.js";

function makeTracks(count, prefix = "Track") {
    return Array.from({ length: count }, (_, idx) => ({
        title: `${prefix} ${idx + 1}`,
        trackId: `${prefix}-${idx + 1}`,
        streamUrl: `https://t4.bcbits.com/stream/${prefix.toLowerCase()}-${idx + 1}.mp3`,
        duration: "03:00",
        titleLink: "",
    }));
}

function createCheckoutEnv(items) {
    const blob = {
        return_url: "https://artist.bandcamp.com/album/one",
        order: {
            address_ids: [""],
            items_by_address: { "": items },
            items,
        },
    };
    const win = new Window({ url: "https://bandcamp.com/cart/checkout?cart_id=9" });
    const doc = win.document;
    doc.body.innerHTML = `
        <div id="checkout" class="checkout-vm" data-blob='${JSON.stringify(blob)}'>
            <div class="order-recap">
                <ul>
                    ${items
                        .map(
                            (item) => `
                        <li class="order-entry-panel">
                            <div class="flex-row">
                                <div class="item-image"><div class="image-wrapper"><img src="https://f4.bcbits.com/img/a${item.sale_item_id}_7.jpg"></div></div>
                                <div class="item-description">
                                    <span class="title">${item.item_title}</span>
                                    <span class="detail band">by ${item.credit}</span>
                                </div>
                                <div class="pricing"><div class="item-total"><span class="value">$5</span></div></div>
                            </div>
                        </li>`,
                        )
                        .join("")}
                </ul>
            </div>
        </div>
    `;

    const previousDocument = globalThis.document;
    const previousWindow = globalThis.window;
    globalThis.document = doc;
    globalThis.window = win;

    return {
        win,
        doc,
        restore() {
            globalThis.document = previousDocument;
            globalThis.window = previousWindow;
            win.close();
        },
    };
}

test("silently fetches tracklists with minimal UI: no toolbar, no meta row, no per-track play glyph, auto-expands first 3, caps at 8", async () => {
    assert.equal(CHECKOUT_AUTO_EXPAND_COUNT, 3);
    assert.equal(CHECKOUT_INITIAL_VISIBLE_TRACKS, 8);

    const items = [
        { sale_item_id: 101, item_title: "Album 1", credit: "Artist 1", item_type: "a", item_id: 1 },
        { sale_item_id: 102, item_title: "Album 2", credit: "Artist 2", item_type: "a", item_id: 2 },
        { sale_item_id: 103, item_title: "Album 3", credit: "Artist 3", item_type: "a", item_id: 3 },
        { sale_item_id: 104, item_title: "Album 4", credit: "Artist 4", item_type: "a", item_id: 4 },
        { sale_item_id: 105, item_title: "Gift Card", credit: "Bandcamp", item_type: "g", item_id: 5 },
    ];

    const cartMetadataItems = [
        { id: 101, item_type: "a", item_id: 1, url: "https://a1.bandcamp.com/album/album-1" },
        { id: 102, item_type: "a", item_id: 2, url: "https://a2.bandcamp.com/album/album-2" },
        { id: 103, item_type: "a", item_id: 3, url: "https://a3.bandcamp.com/album/album-3" },
        { id: 104, item_type: "a", item_id: 4, url: "https://a4.bandcamp.com/album/album-4" },
        { id: 105, item_type: "g", item_id: 5, url: "" },
    ];

    const releaseDataByUrl = new Map([
        ["https://a1.bandcamp.com/album/album-1", { title: "Album 1", artist: "Artist 1", tracks: makeTracks(12, "A1") }],
        ["https://a2.bandcamp.com/album/album-2", { title: "Album 2", artist: "Artist 2", tracks: makeTracks(4, "A2") }],
        ["https://a3.bandcamp.com/album/album-3", { title: "Album 3", artist: "Artist 3", tracks: makeTracks(8, "A3") }],
        ["https://a4.bandcamp.com/album/album-4", { title: "Album 4", artist: "Artist 4", tracks: makeTracks(5, "A4") }],
    ]);

    const played = [];
    const env = createCheckoutEnv(items);

    try {
        const controller = mountCheckoutItemRemoval({
            doc: env.doc,
            locationObj: env.win.location,
            ObserverCtor: env.win.MutationObserver,
            fetchImpl: async (_url, init) => {
                const body = new URLSearchParams(init.body);
                assert.equal(body.get("req"), "del");
                assert.equal(body.get("id"), "0");
                assert.equal(body.get("sync_num"), "0");
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        req: "del",
                        resync: true,
                        cart_data: { sync_num: 6, items: cartMetadataItems },
                    }),
                };
            },
            tracklistOptions: {
                getReleaseDataImpl: async (ctx) => ({
                    data: releaseDataByUrl.get(ctx.releaseUrl),
                    fromCache: true,
                    stale: false,
                }),
                playTrackImpl: (button, track, data, releaseUrl) => {
                    played.push({
                        title: track.title,
                        releaseUrl,
                        hasButton: Boolean(button),
                        trackCount: data.tracks.length,
                    });
                },
            },
        });

        await controller.tracklistController.readyPromise;

        // No top toolbar and no per-card meta row or play glyph clutter.
        assert.equal(env.doc.querySelector(".bcampx-checkout-toolbar"), null);
        assert.equal(env.doc.querySelector(".bcampx-checkout-meta-row"), null);
        assert.equal(env.doc.querySelector(".bcampx-checkout-play-glyph"), null);

        const panels = Array.from(env.doc.querySelectorAll("li.order-entry-panel"));
        assert.equal(panels.length, 5);

        // First 3 auto-expand their tracklists; 4th shows a quiet "Show 5 tracks" button; 5th (gift card) has no drawer.
        assert.ok(panels[0].querySelector("ol.bcampx-checkout-tracks"));
        assert.ok(panels[1].querySelector("ol.bcampx-checkout-tracks"));
        assert.ok(panels[2].querySelector("ol.bcampx-checkout-tracks"));
        assert.equal(panels[3].querySelector("ol.bcampx-checkout-tracks"), null);
        const showBtn4 = panels[3].querySelector("button.bcampx-checkout-show-tracklist");
        assert.ok(showBtn4);
        assert.equal(showBtn4.textContent, "Show 5 tracks");
        assert.equal(panels[4].querySelector(".bcampx-checkout-drawer"), null);

        // Album 1 has 12 tracks -> 4 marked extra (hidden initially) + Expand all button.
        const drawer1 = panels[0].querySelector(".bcampx-checkout-drawer");
        assert.equal(drawer1.querySelectorAll(".bcampx-checkout-track-item").length, 12);
        assert.equal(drawer1.querySelectorAll(".bcampx-checkout-track-item--extra").length, 4);
        assert.equal(drawer1.classList.contains("bcampx-checkout-drawer--all-tracks"), false);
        const expandTracksBtn = drawer1.querySelector("button.bcampx-checkout-expand-tracks");
        assert.ok(expandTracksBtn);
        assert.equal(expandTracksBtn.textContent, "Expand all (12 tracks)");

        expandTracksBtn.click();
        assert.equal(drawer1.classList.contains("bcampx-checkout-drawer--all-tracks"), true);
        assert.equal(expandTracksBtn.textContent, "Show less");

        // Album 3 has exactly 8 tracks -> no extra tracks and no Expand all button.
        const drawer3 = panels[2].querySelector(".bcampx-checkout-drawer");
        assert.equal(drawer3.querySelectorAll(".bcampx-checkout-track-item--extra").length, 0);
        assert.equal(drawer3.querySelector("button.bcampx-checkout-expand-tracks"), null);

        // Clicking "Show 5 tracks" on Album 4 expands its tracklist in place.
        showBtn4.click();
        assert.equal(panels[3].querySelectorAll(".bcampx-checkout-track-item").length, 5);

        // Clicking a track title button triggers playback cleanly.
        const track1Btn = panels[0].querySelector("button.bcampx-checkout-track-btn");
        assert.equal(track1Btn.textContent, "A1 1");
        track1Btn.click();
        assert.equal(played.length, 1);
        assert.equal(played[0].title, "A1 1");
        assert.equal(played[0].releaseUrl, "https://a1.bandcamp.com/album/album-1");

        controller.destroy();
    } finally {
        env.restore();
    }
});
