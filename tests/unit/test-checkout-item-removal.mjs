#!/usr/bin/env node

import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import {
    buildCartDeleteBody,
    deleteCheckoutCartItem,
    extractOrderedCheckoutItems,
    isCheckoutPage,
    mountCheckoutItemRemoval,
    resolveCheckoutClientId,
    resolveSafeReturnUrl,
} from "../../src/features/checkout/checkout-item-removal.js";

function createCheckoutDom(blob, { url = "https://bandcamp.com/cart/checkout?cart_id=1", itemsHtml = null } = {}) {
    const win = new Window({ url });
    const doc = win.document;

    const rowsHtml =
        itemsHtml !== null
            ? itemsHtml
            : (blob.order && Array.isArray(blob.order.items) ? blob.order.items : [])
                  .map(
                      (item) => `
                <li class="order-entry-panel">
                    <div class="flex-row">
                        <div class="item-image"><div class="image-wrapper"></div></div>
                        <div class="item-description">
                            <span class="title">${item.item_title}</span>
                            <span class="detail band">by ${item.credit}</span>
                        </div>
                        <div class="pricing"><div class="item-total"><span class="value">$5</span></div></div>
                    </div>
                </li>`,
                  )
                  .join("");

    doc.body.innerHTML = `
        <div id="checkout" class="checkout-vm" data-blob='${JSON.stringify(blob)}'>
            <div class="order-recap">
                <ul>${rowsHtml}</ul>
            </div>
        </div>
    `;

    // Install globals used by markDebugState() in src/utils/dom.js.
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

test("extractOrderedCheckoutItems follows address_ids order and falls back to order.items", () => {
    const multiAddressBlob = {
        order: {
            address_ids: ["addr-2", "addr-1"],
            items_by_address: {
                "addr-1": [{ sale_item_id: 101, item_title: "First" }],
                "addr-2": [
                    { sale_item_id: 201, item_title: "Second A" },
                    { sale_item_id: 202, item_title: "Second B" },
                ],
            },
            items: [
                { sale_item_id: 101, item_title: "First" },
                { sale_item_id: 201, item_title: "Second A" },
                { sale_item_id: 202, item_title: "Second B" },
            ],
        },
    };

    assert.deepEqual(
        extractOrderedCheckoutItems(multiAddressBlob).map((item) => item.sale_item_id),
        [201, 202, 101],
    );

    const fallbackBlob = {
        order: {
            items: [{ sale_item_id: 301, item_title: "Only" }],
        },
    };
    assert.deepEqual(
        extractOrderedCheckoutItems(fallbackBlob).map((item) => item.sale_item_id),
        [301],
    );
});

test("buildCartDeleteBody encodes req=del and only appends client_id when provided", () => {
    const withoutClientId = new URLSearchParams(
        buildCartDeleteBody(412481577, { syncNum: 1, reqId: "0.5" }),
    );
    assert.equal(withoutClientId.get("req"), "del");
    assert.equal(withoutClientId.get("id"), "412481577");
    assert.equal(withoutClientId.get("sync_num"), "1");
    assert.equal(withoutClientId.get("req_id"), "0.5");
    assert.equal(withoutClientId.has("client_id"), false);

    const withClientId = new URLSearchParams(
        buildCartDeleteBody(412481577, {
            syncNum: 5,
            clientId: "ABC123",
            reqId: "0.9",
        }),
    );
    assert.equal(withClientId.get("sync_num"), "5");
    assert.equal(withClientId.get("client_id"), "ABC123");
});

test("resolveSafeReturnUrl allows https and rejects javascript URLs", () => {
    assert.equal(
        resolveSafeReturnUrl(
            "https://artist.bandcamp.com/album/test",
            "https://bandcamp.com/cart/checkout",
        ),
        "https://artist.bandcamp.com/album/test",
    );
    assert.equal(
        resolveSafeReturnUrl(
            "javascript:alert(1)",
            "https://bandcamp.com/cart/checkout",
        ),
        "",
    );
    assert.equal(
        resolveSafeReturnUrl(
            "http://example.com/album/test",
            "https://bandcamp.com/cart/checkout",
        ),
        "",
    );
});

test("deleteCheckoutCartItem handles immediate delete, stale sync_num retry, and empty cart", async () => {
    const calls = [];
    const retryFetch = async (url, init) => {
        calls.push({ url, body: new URLSearchParams(init.body) });
        if (calls.length === 1) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    req: "del",
                    resync: true,
                    cart_data: {
                        sync_num: 7,
                        items: [{ id: 10 }, { id: 20 }],
                    },
                }),
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                req: "del",
                resync: false,
                cart_data: {
                    sync_num: 8,
                    items: [{ id: 20 }],
                },
            }),
        };
    };

    const result = await deleteCheckoutCartItem(10, { fetchImpl: retryFetch });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "/cart/cb");
    assert.equal(calls[0].body.get("sync_num"), "1");
    assert.equal(calls[1].body.get("sync_num"), "7");
    assert.equal(result.hasRemainingItems, true);

    const directCalls = [];
    const directResult = await deleteCheckoutCartItem(10, {
        syncNum: 7,
        fetchImpl: async (_url, init) => {
            directCalls.push(new URLSearchParams(init.body));
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    req: "del",
                    resync: false,
                    cart_data: { sync_num: 8, items: [{ id: 20 }] },
                }),
            };
        },
    });
    assert.equal(directCalls.length, 1);
    assert.equal(directCalls[0].get("sync_num"), "7");
    assert.equal(directResult.hasRemainingItems, true);

    const emptyResult = await deleteCheckoutCartItem(20, {
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                req: "del",
                resync: true,
                cart_data: { is_default: true },
            }),
        }),
    });
    assert.equal(emptyResult.hasRemainingItems, false);

    await assert.rejects(
        () =>
            deleteCheckoutCartItem(30, {
                fetchImpl: async () => ({
                    ok: true,
                    status: 200,
                    json: async () => ({ unexpected_error: true }),
                }),
            }),
        /unexpected cart error/i,
    );
});

test("mountCheckoutItemRemoval injects buttons, survives Knockout rerender, reloads when items remain, and navigates on empty cart", async () => {
    const blob = {
        return_url: "https://artist.bandcamp.com/album/alpha",
        order: {
            address_ids: [""],
            items_by_address: {
                "": [
                    { sale_item_id: 501, item_title: "Alpha", credit: "Artist A" },
                    { sale_item_id: 502, item_title: "Beta", credit: "Artist B" },
                ],
            },
            items: [
                { sale_item_id: 501, item_title: "Alpha", credit: "Artist A" },
                { sale_item_id: 502, item_title: "Beta", credit: "Artist B" },
            ],
        },
    };

    const env = createCheckoutDom(blob);
    try {
        assert.equal(isCheckoutPage(env.win.location, env.doc), true);
        assert.equal(resolveCheckoutClientId(env.doc), "");

        let reloadCount = 0;
        let navigatedUrl = "";
        const postedBodies = [];

        const controller = mountCheckoutItemRemoval({
            doc: env.doc,
            locationObj: env.win.location,
            ObserverCtor: env.win.MutationObserver,
            enableTracklist: false,
            reload: () => {
                reloadCount += 1;
            },
            navigate: (url) => {
                navigatedUrl = url;
            },
            fetchImpl: async (_url, init) => {
                postedBodies.push(new URLSearchParams(init.body));
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        req: "del",
                        resync: true,
                        cart_data: {
                            sync_num: 3,
                            items: [{ id: 502 }],
                        },
                    }),
                };
            },
        });

        assert.ok(controller);
        let buttons = Array.from(
            env.doc.querySelectorAll("button.bcampx-checkout-remove"),
        );
        assert.equal(buttons.length, 2);
        assert.equal(buttons[0].getAttribute("data-bcampx-sale-item-id"), "501");
        assert.equal(buttons[1].getAttribute("data-bcampx-sale-item-id"), "502");

        // Simulate Knockout replacing the <ul> contents on binding initialization.
        const ul = env.doc.querySelector(".order-recap ul");
        ul.innerHTML = `
            <li class="order-entry-panel">
                <div class="flex-row">
                    <div class="item-description"><span class="title">Alpha</span><span class="detail band">by Artist A</span></div>
                    <div class="pricing"></div>
                </div>
            </li>
            <li class="order-entry-panel">
                <div class="flex-row">
                    <div class="item-description"><span class="title">Beta</span><span class="detail band">by Artist B</span></div>
                    <div class="pricing"></div>
                </div>
            </li>
        `;
        await new Promise((resolve) => setTimeout(resolve, 10));

        buttons = Array.from(
            env.doc.querySelectorAll("button.bcampx-checkout-remove"),
        );
        assert.equal(buttons.length, 2);
        assert.equal(buttons[0].getAttribute("data-bcampx-sale-item-id"), "501");

        buttons[0].click();
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(postedBodies.length, 1);
        assert.equal(postedBodies[0].get("req"), "del");
        assert.equal(postedBodies[0].get("id"), "501");
        assert.equal(reloadCount, 1);
        assert.equal(navigatedUrl, "");

        controller.destroy();
    } finally {
        env.restore();
    }

    // Last item in cart navigates cleanly to return_url instead of bouncing to homepage.
    const emptyEnv = createCheckoutDom({
        return_url: "https://artist.bandcamp.com/album/last",
        order: {
            address_ids: [""],
            items_by_address: {
                "": [{ sale_item_id: 901, item_title: "Last", credit: "Artist Z" }],
            },
            items: [{ sale_item_id: 901, item_title: "Last", credit: "Artist Z" }],
        },
    });
    try {
        let navigatedUrl = "";
        let reloadCount = 0;
        const controller = mountCheckoutItemRemoval({
            doc: emptyEnv.doc,
            locationObj: emptyEnv.win.location,
            ObserverCtor: emptyEnv.win.MutationObserver,
            enableTracklist: false,
            reload: () => {
                reloadCount += 1;
            },
            navigate: (url) => {
                navigatedUrl = url;
            },
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    req: "del",
                    resync: true,
                    cart_data: { is_default: true },
                }),
            }),
        });

        emptyEnv.doc.querySelector("button.bcampx-checkout-remove").click();
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(navigatedUrl, "https://artist.bandcamp.com/album/last");
        assert.equal(reloadCount, 0);
        controller.destroy();
    } finally {
        emptyEnv.restore();
    }
});

test("mountCheckoutItemRemoval recovers UI and shows alert when deletion fails", async () => {
    const env = createCheckoutDom({
        return_url: "https://artist.bandcamp.com/album/fail",
        order: {
            address_ids: [""],
            items_by_address: {
                "": [{ sale_item_id: 701, item_title: "Fail", credit: "Artist F" }],
            },
            items: [{ sale_item_id: 701, item_title: "Fail", credit: "Artist F" }],
        },
    });

    try {
        let reloadCount = 0;
        const controller = mountCheckoutItemRemoval({
            doc: env.doc,
            locationObj: env.win.location,
            ObserverCtor: env.win.MutationObserver,
            enableTracklist: false,
            reload: () => {
                reloadCount += 1;
            },
            fetchImpl: async () => ({
                ok: false,
                status: 500,
                json: async () => ({}),
            }),
        });

        const button = env.doc.querySelector("button.bcampx-checkout-remove");
        button.click();
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(reloadCount, 0);
        assert.equal(button.disabled, false);
        assert.equal(button.textContent, "\u00d7");
        const alertBanner = env.doc.querySelector(".bcampx-checkout-error");
        assert.ok(alertBanner);
        assert.match(alertBanner.textContent, /Could not remove/i);
        controller.destroy();
    } finally {
        env.restore();
    }
});
