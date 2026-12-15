#!/usr/bin/env node

// Integration test for the extension content-script adapter.
//
// Loads the shared/error/content scripts in a VM with a fake WebExtension
// namespace, verifying host bridge publication, storage round-trip, and
// shared runtime/quota error guidance.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function createFakeChrome({ store, responses, failWritesWith = "" }) {
    const chrome = {
        runtime: {
            lastError: null,
            getURL: (assetPath) => `chrome-extension://fake/${assetPath}`,
            onMessage: { addListener: () => {} },
            sendMessage: callbackApi((message) => {
                const respond = responses[message.type];
                if (!respond) {
                    return { ok: false, error: "unexpected message" };
                }
                return respond(message);
            }),
        },
        storage: {
            onChanged: { addListener: () => {} },
            local: {
                get: callbackApi((keys) => {
                    const values = {};
                    for (const key of keys) {
                        if (key in store) {
                            values[key] = store[key];
                        }
                    }
                    return values;
                }),
                set: (items, callback) => {
                    if (failWritesWith) {
                        chrome.runtime.lastError = { message: failWritesWith };
                        setTimeout(() => {
                            callback();
                            chrome.runtime.lastError = null;
                        }, 0);
                        return;
                    }
                    Object.assign(store, items);
                    setTimeout(callback, 0);
                },
                remove: callbackApi((keys) => {
                    if (Array.isArray(keys)) {
                        for (const key of keys) {
                            delete store[key];
                        }
                        return;
                    }
                    delete store[keys];
                }),
            },
        },
        permissions: {
            onAdded: { addListener: () => {} },
            contains: callbackApi(() => true),
        },
        tabs: { create: callbackApi(() => ({ id: 1 })) },
    };

    function callbackApi(fn) {
        return (...args) => {
            const callback = args[args.length - 1];
            const result = fn(...args.slice(0, -1));
            if (typeof callback === "function") {
                setTimeout(() => callback(result), 0);
            }
            return undefined;
        };
    }

    return chrome;
}

function createDocumentElement() {
    return {
        attributes: {},
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return name in this.attributes ? this.attributes[name] : null;
        },
    };
}

async function loadAdapter(chrome) {
    const documentElement = createDocumentElement();
    const sandbox = {
        chrome,
        console,
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        Map,
        Set,
        Object,
        Array,
        String,
        Boolean,
        Number,
        Error,
        Math,
        Date,
        JSON,
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.document = { documentElement };

    const context = vm.createContext(sandbox);
    for (const file of [
        "extension.shared.js",
        "extension.host-errors.js",
        "extension.content.js",
    ]) {
        const source = await readFile(path.join(rootDir, "extension", file), "utf8");
        vm.runInContext(source, context, { filename: file });
    }

    return { host: context.__BCAMPX_HOST__, documentElement };
}

test("healthy extension publishes host bridge, round-trips storage, and maps runtime errors", async () => {
    const healthy = await loadAdapter(
        createFakeChrome({
            store: {},
            responses: {
                "bcampx:get-host-permissions": () => ({ ok: true, origins: [] }),
                "bcampx:storage-get-by-prefix": () => ({ ok: true, values: {} }),
                "bcampx:fetch": () => ({
                    ok: false,
                    error: "Receiving end does not exist.",
                }),
            },
        }),
    );

    assert.ok(healthy.host);
    assert.equal(healthy.host.kind, "webextension");
    assert.equal(healthy.documentElement.attributes["data-bcampx-host"], "webextension");

    await healthy.host.storageSet("bcampx:probe", { value: 2 });
    assert.deepEqual(await healthy.host.storageGet("bcampx:probe", null), { value: 2 });

    await assert.rejects(
        () => healthy.host.requestJson("https://bandcamp.com/api/nothing"),
        {
            message:
                "Extension was updated or reloaded. Refresh this Bandcamp tab and try again.",
        },
    );
});

test("full storage quota is reported with actionable guidance", async () => {
    const full = await loadAdapter(
        createFakeChrome({
            store: {},
            responses: {
                "bcampx:get-host-permissions": () => ({ ok: true, origins: [] }),
            },
            failWritesWith: "QUOTA_BYTES quota exceeded",
        }),
    );

    await assert.rejects(
        () => full.host.storageSet("bcampx:probe", { value: 1 }),
        {
            message:
                "Extension storage is full. Clear Bandcamplifier's extension storage or restart the browser and try again.",
        },
    );
});

test("content adapter handles open-settings message and runs same-origin credentialed fetches locally", async () => {
    const messageListeners = [];
    const backgroundMessages = [];
    const chrome = createFakeChrome({
        store: {},
        responses: {
            "bcampx:get-host-permissions": () => ({ ok: true, origins: [] }),
            "bcampx:fetch": (msg) => {
                backgroundMessages.push(msg);
                return { ok: true, response: { status: 200, responseText: '{"via":"bg"}' } };
            },
        },
    });
    chrome.runtime.onMessage.addListener = (fn) => {
        messageListeners.push(fn);
    };

    const documentElement = createDocumentElement();
    const localFetches = [];
    const sandbox = {
        chrome,
        console,
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        Map,
        Set,
        Object,
        Array,
        String,
        Boolean,
        Number,
        Error,
        Math,
        Date,
        JSON,
        AbortController,
        location: {
            protocol: "https:",
            origin: "https://bandcamp.com",
            href: "https://bandcamp.com/test/feed",
        },
        fetch: async (url, init) => {
            localFetches.push({ url, init });
            return {
                status: 200,
                text: async () => '{"via":"content"}',
            };
        },
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    sandbox.document = { documentElement };

    const context = vm.createContext(sandbox);
    for (const file of [
        "extension.shared.js",
        "extension.host-errors.js",
        "extension.content.js",
    ]) {
        const source = await readFile(path.join(rootDir, "extension", file), "utf8");
        vm.runInContext(source, context, { filename: file });
    }

    const host = context.__BCAMPX_HOST__;

    // Toolbar open-settings message triggers subscriber in top frame
    let openCalls = 0;
    host.subscribeOpenSettings(() => {
        openCalls += 1;
        return true;
    });
    let reply = null;
    messageListeners.forEach((listener) => {
        listener({ type: "bcampx:open-settings" }, {}, (payload) => {
            reply = payload;
        });
    });
    assert.equal(openCalls, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(reply)), { ok: true, opened: true });

    // Same-origin credentialed request stays in content script (uses tab cookie jar)
    const sameOriginRes = await host.requestJson(
        "https://bandcamp.com/api/fancollection/1/collection_items",
        { method: "POST", credentials: "include", data: "{}" },
    );
    assert.deepEqual(JSON.parse(JSON.stringify(sameOriginRes)), { via: "content" });
    assert.equal(localFetches.length, 1);
    assert.equal(backgroundMessages.length, 0);

    // Cross-origin request still goes through background script
    const crossOriginRes = await host.requestJson(
        "https://artist.bandcamp.com/album/demo",
        { method: "GET", credentials: "include" },
    );
    assert.deepEqual(JSON.parse(JSON.stringify(crossOriginRes)), { via: "bg" });
    assert.equal(backgroundMessages.length, 1);
});

test("content adapter skips host permission lookup in subframes and supports prefix subscription & batch remove", async () => {
    const store = {
        "bcampx:releaseTag:a1": { tags: ["ambient"], ts: 1 },
        "bcampx:releaseTag:a2": { tags: ["dub"], ts: 2 },
        "bcampx:keep": { ok: true },
    };
    const storageListeners = [];
    let permissionRequests = 0;
    const chrome = createFakeChrome({
        store,
        responses: {
            "bcampx:get-host-permissions": () => {
                permissionRequests += 1;
                return { ok: true, origins: [] };
            },
        },
    });
    chrome.storage.onChanged.addListener = (fn) => {
        storageListeners.push(fn);
    };

    const documentElement = createDocumentElement();
    const sandbox = {
        chrome,
        console,
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        Map,
        Set,
        Object,
        Array,
        String,
        Boolean,
        Number,
        Error,
        Math,
        Date,
        JSON,
        location: {
            protocol: "https:",
            origin: "https://bandcamp.com",
            href: "https://bandcamp.com/EmbeddedPlayer/album=1",
        },
        top: {},
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.document = { documentElement };

    const context = vm.createContext(sandbox);
    for (const file of [
        "extension.shared.js",
        "extension.host-errors.js",
        "extension.content.js",
    ]) {
        const source = await readFile(path.join(rootDir, "extension", file), "utf8");
        vm.runInContext(source, context, { filename: file });
    }

    const host = context.__BCAMPX_HOST__;
    assert.equal(permissionRequests, 0);

    const observed = [];
    const unsubscribe = host.subscribeStoragePrefix(
        "bcampx:releaseTag:",
        (key, value) => observed.push({ key, value }),
    );
    storageListeners.forEach((listener) =>
        listener(
            {
                "bcampx:releaseTag:a3": { newValue: { tags: ["techno"], ts: 3 } },
                "bcampx:other": { newValue: 123 },
            },
            "local",
        ),
    );
    assert.equal(observed.length, 1);
    assert.equal(observed[0].key, "bcampx:releaseTag:a3");
    unsubscribe();

    await host.storageRemoveMany(["bcampx:releaseTag:a1", "bcampx:releaseTag:a2"]);
    assert.equal("bcampx:releaseTag:a1" in store, false);
    assert.equal("bcampx:releaseTag:a2" in store, false);
    assert.equal("bcampx:keep" in store, true);
});
