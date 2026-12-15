#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sharedPath = path.join(rootDir, "extension", "extension.shared.js");
const backgroundPath = path.join(rootDir, "extension", "extension.background.js");

async function loadBackground({
    kind = "browser",
    inIncognitoContext = false,
    permissionsContains = async () => true,
    sendMessageImpl = async () => ({ ok: true, opened: true }),
    fetchImpl = async () => ({ status: 200, text: async () => "ok" }),
} = {}) {
    const EXTENSION_ID = "bcampx-compat-test";
    const createdTabs = [];
    const sentMessages = [];
    const actionListeners = [];
    const localStore = {
        "bcampx:userSettings": { playerAppearance: "compact" },
        "bcampx:artistMusicView": "feed",
        "bcampx:release:https://a.bandcamp.com/album/1": { title: "One" },
        "bcampx:releaseTag:a123": { tags: ["ambient"], ts: 1 },
        "bcampx:tagIndex:99:collection": { items: [] },
        "bcampx:releaseCacheIndex": { "bcampx:release:https://a.bandcamp.com/album/1": 1 },
    };

    const api = {
        runtime: {
            id: EXTENSION_ID,
            lastError: null,
            onMessage: { addListener() {} },
            getURL: (page) =>
                `${kind === "browser" ? "moz" : "chrome"}-extension://bcampx-test/${page}`,
        },
        action: {
            onClicked: {
                addListener(fn) {
                    actionListeners.push(fn);
                },
            },
        },
        extension: {
            inIncognitoContext,
        },
        storage: {
            session: {
                get: kind === "browser"
                    ? async () => ({})
                    : (_keys, cb) => cb({}),
                set: kind === "browser"
                    ? async () => {}
                    : (_items, cb) => cb(),
            },
            local: {
                getKeys:
                    kind === "browser"
                        ? async () => Object.keys(localStore)
                        : undefined,
                get:
                    kind === "browser"
                        ? async () => ({ ...localStore })
                        : (_keys, cb) => cb({ ...localStore }),
                set:
                    kind === "browser"
                        ? async (items) => {
                              Object.assign(localStore, items);
                          }
                        : (items, cb) => {
                              Object.assign(localStore, items);
                              cb();
                          },
                remove:
                    kind === "browser"
                        ? async (keys) => {
                              for (const key of Array.isArray(keys) ? keys : [keys]) {
                                  delete localStore[key];
                              }
                          }
                        : (keys, cb) => {
                              for (const key of Array.isArray(keys) ? keys : [keys]) {
                                  delete localStore[key];
                              }
                              cb();
                          },
            },
        },
        permissions: {
            contains:
                kind === "browser"
                    ? (payload) => Promise.resolve(permissionsContains(payload))
                    : (payload, cb) =>
                          Promise.resolve(permissionsContains(payload)).then((v) =>
                              cb(v),
                          ),
        },
        tabs: {
            onRemoved: { addListener() {} },
            create:
                kind === "browser"
                    ? async (props) => {
                          const tab = { id: 500 + createdTabs.length, ...props };
                          createdTabs.push(tab);
                          return tab;
                      }
                    : (props, cb) => {
                          const tab = { id: 500 + createdTabs.length, ...props };
                          createdTabs.push(tab);
                          cb(tab);
                      },
            sendMessage:
                kind === "browser"
                    ? async (tabId, message, options) => {
                          sentMessages.push({ tabId, message, options });
                          return sendMessageImpl(tabId, message, options);
                      }
                    : (tabId, message, optionsOrCb, maybeCb) => {
                          const options =
                              typeof optionsOrCb === "function"
                                  ? undefined
                                  : optionsOrCb;
                          const cb =
                              typeof optionsOrCb === "function"
                                  ? optionsOrCb
                                  : maybeCb;
                          sentMessages.push({ tabId, message, options });
                          Promise.resolve(sendMessageImpl(tabId, message, options))
                              .then((res) => {
                                  api.runtime.lastError = null;
                                  cb(res);
                              })
                              .catch((err) => {
                                  api.runtime.lastError = {
                                      message: err && err.message ? err.message : "failed",
                                  };
                                  cb(undefined);
                                  api.runtime.lastError = null;
                              });
                      },
        },
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        URL,
        URLSearchParams,
        Promise,
        Map,
        Set,
        Date,
        JSON,
        String,
        Number,
        Boolean,
        Object,
        Array,
        Error,
        TypeError,
        RegExp,
        AbortController,
        fetch: fetchImpl,
        navigator: { onLine: true },
        [kind === "browser" ? "browser" : "chrome"]: api,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    vm.runInContext(await readFile(sharedPath, "utf8"), sandbox, {
        filename: "extension.shared.js",
    });
    vm.runInContext(await readFile(backgroundPath, "utf8"), sandbox, {
        filename: "extension.background.js",
    });

    return { sandbox, createdTabs, sentMessages, actionListeners, localStore, EXTENSION_ID };
}

test("toolbar action opens settings directly on Bandcamp tabs and standalone settings page otherwise", async () => {
    const bg = await loadBackground({
        kind: "browser",
        sendMessageImpl: async (tabId) => {
            if (tabId === 10) {
                return { ok: true, opened: true };
            }
            throw new Error("Could not establish connection. Receiving end does not exist.");
        },
    });

    assert.equal(bg.actionListeners.length, 1);

    // Active Bandcamp tab with content script -> opens in-page directly
    const inPage = await bg.sandbox.handleToolbarActionClick({
        id: 10,
        url: "https://bandcamp.com/test/feed",
    });
    assert.deepEqual(JSON.parse(JSON.stringify(inPage)), {
        opened: true,
        mode: "in-page",
    });
    assert.equal(bg.createdTabs.length, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(bg.sentMessages[0])), {
        tabId: 10,
        message: { type: "bcampx:open-settings" },
        options: { frameId: 0 },
    });

    // Non-Bandcamp tab (or stale tab) -> opens standalone settings directly
    const otherSite = await bg.sandbox.handleToolbarActionClick({
        id: 12,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(otherSite)), {
        opened: true,
        mode: "standalone",
    });
    assert.equal(bg.createdTabs.length, 1);
    assert.match(
        bg.createdTabs[0].url,
        /extension\.settings\.html$/,
    );
    assert.equal(bg.createdTabs[0].openerTabId, 12);
});

test("background omits credentials for Firefox containers and private tabs but preserves them for normal and Chrome split incognito", async () => {
    const firefoxBg = await loadBackground({ kind: "browser" });

    const containerReq = await firefoxBg.sandbox.validateFetchRequest(
        {
            url: "https://artist.bandcamp.com/album/demo",
            method: "GET",
            credentials: "include",
        },
        {
            id: firefoxBg.EXTENSION_ID,
            url: "https://bandcamp.com/feed",
            tab: { id: 1, incognito: false, cookieStoreId: "firefox-container-2" },
        },
    );
    assert.equal(containerReq.credentials, "omit");

    const privateReq = await firefoxBg.sandbox.validateFetchRequest(
        {
            url: "https://artist.bandcamp.com/album/demo",
            method: "GET",
            credentials: "include",
        },
        {
            id: firefoxBg.EXTENSION_ID,
            url: "https://bandcamp.com/feed",
            tab: { id: 2, incognito: true, cookieStoreId: "firefox-private" },
        },
    );
    assert.equal(privateReq.credentials, "omit");

    const normalReq = await firefoxBg.sandbox.validateFetchRequest(
        {
            url: "https://artist.bandcamp.com/album/demo",
            method: "GET",
            credentials: "include",
        },
        {
            id: firefoxBg.EXTENSION_ID,
            url: "https://bandcamp.com/feed",
            tab: { id: 3, incognito: false, cookieStoreId: "firefox-default" },
        },
    );
    assert.equal(normalReq.credentials, "include");

    // Chrome split incognito runs in an isolated incognito service worker
    const chromeSplitBg = await loadBackground({
        kind: "chrome",
        inIncognitoContext: true,
    });
    const chromeIncogReq = await chromeSplitBg.sandbox.validateFetchRequest(
        {
            url: "https://artist.bandcamp.com/album/demo",
            method: "GET",
            credentials: "include",
        },
        {
            id: chromeSplitBg.EXTENSION_ID,
            url: "https://bandcamp.com/feed",
            tab: { id: 4, incognito: true },
        },
    );
    assert.equal(chromeIncogReq.credentials, "include");
});

test("revoked Bandcamp host permission produces an actionable error instead of a generic VPN message", async () => {
    const bg = await loadBackground({
        kind: "browser",
        permissionsContains: async () => false,
        fetchImpl: async () => {
            throw new TypeError("NetworkError when attempting to fetch resource.");
        },
    });

    await assert.rejects(
        () =>
            bg.sandbox.handleFetchRequest(
                {
                    url: "https://artist.bandcamp.com/album/demo",
                    method: "GET",
                },
                {
                    id: bg.EXTENSION_ID,
                    url: "https://bandcamp.com/feed",
                    tab: { id: 5, incognito: false, cookieStoreId: "firefox-default" },
                },
            ),
        /Bandcamp site permission is disabled/i,
    );
});

test("clear storage cache removes only cache entries and works from standalone settings page", async () => {
    const bg = await loadBackground({ kind: "browser" });

    // Rejects untrusted third-party sender
    await assert.rejects(
        () =>
            bg.sandbox.handleClearStorageCache({
                id: bg.EXTENSION_ID,
                url: "https://evil.example/page",
            }),
        /unknown sender/i,
    );

    // Succeeds from standalone extension.settings.html and keeps user settings
    const result = await bg.sandbox.handleClearStorageCache({
        id: bg.EXTENSION_ID,
        url: "moz-extension://bcampx-test/extension.settings.html",
    });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { removedCount: 4 });
    assert.deepEqual(Object.keys(bg.localStore).sort(), [
        "bcampx:artistMusicView",
        "bcampx:userSettings",
    ]);
});
