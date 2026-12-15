"use strict";

(() => {
    const {
        isCacheStorageKey,
        normalizeCustomHostPermissionPattern,
        getExtensionApi,
        callExtensionApi,
        closeCurrentTab: closeExtensionTab,
    } = globalThis.__BCAMPX_EXT_SHARED__;
    const runtimeApi = getExtensionApi();
    const grantedHostOrigins = new Set();
    const pendingHostPermissionRequests = new Map();
    const pendingHostPermissionOrigins = new Map();
    const storageKeySubscribers = new Map();
    const storagePrefixSubscribers = new Map();
    const openSettingsSubscribers = new Set();
    const HOST_PERMISSION_REQUEST_TIMEOUT_MS = 120000;
    const ALLOWED_CONTENT_FETCH_METHODS = new Set(["GET", "POST"]);
    const ALLOWED_CONTENT_FETCH_HEADERS = new Set([
        "accept",
        "content-type",
        "x-requested-with",
    ]);
    const MAX_CONTENT_FETCH_TIMEOUT_MS = 15000;

    if (!runtimeApi || !runtimeApi.storage) {
        return;
    }

    if (globalThis.__BCAMPX_HOST__) {
        return;
    }

    setupRuntimeMessageBridge();
    setupStorageChangeBridge();
    if (
        (typeof window === "undefined" ||
            !window.top ||
            window.top === window) &&
        (typeof window === "undefined" ||
            !window.location ||
            window.location.protocol === "https:")
    ) {
        refreshGrantedHostPermissions();
    }

    globalThis.__BCAMPX_HOST__ = {
        kind: "webextension",
        requestHtml: (url, options = {}) => requestText(url, options),
        requestJson: (url, options = {}) => requestJson(url, options),
        requestHostPermission,
        hasHostPermission,
        storageGet,
        storageSet,
        storageGetByPrefix,
        storageRemove,
        storageRemoveMany,
        storageClearCache,
        subscribeStorageKey,
        subscribeStoragePrefix,
        subscribeOpenSettings,
        closeCurrentTab,
    };
    if (document.documentElement) {
        document.documentElement.setAttribute("data-bcampx-host", "webextension");
    }

    function requestText(url, options = {}) {
        const sameOriginRequest = resolveSameOriginContentFetchRequest(
            url,
            options,
        );
        if (sameOriginRequest) {
            return executeSameOriginContentFetch(sameOriginRequest);
        }

        return sendRuntimeMessage({
            type: "bcampx:fetch",
            url,
            method: options.method || "GET",
            headers: options.headers,
            body: options.data,
            credentials: options.credentials,
            timeoutMs: options.timeoutMs,
        }).then((payload) => {
            const response = getSuccessfulFetchResponse(payload);
            return response.responseText || "";
        });
    }

    // Same-origin credentialed requests run directly in the tab so Firefox
    // Multi-Account Containers and Private Browsing use the tab's own cookie
    // jar instead of the shared spanning background context.
    function resolveSameOriginContentFetchRequest(rawUrl, options = {}) {
        if (
            typeof fetch !== "function" ||
            typeof rawUrl !== "string" ||
            !rawUrl ||
            typeof window === "undefined" ||
            !window.location ||
            window.location.protocol !== "https:" ||
            !window.location.origin
        ) {
            return null;
        }

        let parsed;
        try {
            parsed = new URL(rawUrl);
        } catch (_error) {
            return null;
        }

        if (
            parsed.protocol !== "https:" ||
            parsed.origin !== window.location.origin
        ) {
            return null;
        }

        const method = String(options.method || "GET").trim().toUpperCase();
        if (!ALLOWED_CONTENT_FETCH_METHODS.has(method)) {
            return null;
        }

        const defaultCredentials = method === "GET" ? "omit" : "include";
        const credentials = String(options.credentials || defaultCredentials)
            .trim()
            .toLowerCase();
        if (credentials !== "include") {
            return null;
        }

        const sanitizedHeaders = sanitizeContentFetchHeaders(options.headers);
        const body =
            method === "POST" && typeof options.data === "string"
                ? options.data
                : undefined;
        const rawTimeout = Number(options.timeoutMs || 0);
        const timeoutMs =
            Number.isFinite(rawTimeout) && rawTimeout > 0
                ? Math.min(Math.round(rawTimeout), MAX_CONTENT_FETCH_TIMEOUT_MS)
                : 0;

        return {
            url: parsed.toString(),
            method,
            headers: sanitizedHeaders,
            body,
            timeoutMs,
        };
    }

    function sanitizeContentFetchHeaders(headers) {
        if (!headers || typeof headers !== "object") {
            return undefined;
        }

        const sanitized = {};
        let hasAny = false;
        Object.entries(headers).forEach(([key, value]) => {
            if (
                typeof key === "string" &&
                typeof value === "string" &&
                ALLOWED_CONTENT_FETCH_HEADERS.has(key.toLowerCase())
            ) {
                sanitized[key] = value;
                hasAny = true;
            }
        });
        return hasAny ? sanitized : undefined;
    }

    async function executeSameOriginContentFetch(request) {
        const controller =
            typeof AbortController === "function"
                ? new AbortController()
                : null;
        const timeoutId =
            request.timeoutMs > 0
                ? window.setTimeout(() => {
                      if (controller && typeof controller.abort === "function") {
                          controller.abort();
                      }
                  }, request.timeoutMs)
                : 0;

        try {
            const response = await fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                credentials: "include",
                redirect: "follow",
                signal: controller ? controller.signal : undefined,
            });
            if (response.status < 200 || response.status >= 300) {
                throw new Error(`HTTP ${response.status}`);
            }
            return await response.text();
        } catch (error) {
            if (error && error.name === "AbortError") {
                throw new Error("Network request timed out.");
            }
            throw normalizeExtensionError(error);
        } finally {
            if (timeoutId) {
                window.clearTimeout(timeoutId);
            }
        }
    }

    function requestJson(url, options = {}) {
        return requestText(url, options).then((text) => {
            try {
                return JSON.parse(text || "null");
            } catch (_error) {
                throw new Error("Invalid JSON response.");
            }
        });
    }

    function requestHostPermission(url) {
        const originPattern = normalizeCustomHostPermissionPattern(url);
        if (!originPattern) {
            return Promise.reject(
                normalizeExtensionError(
                    new Error("Only HTTPS Bandcamp custom domains can be requested."),
                ),
            );
        }

        if (grantedHostOrigins.has(originPattern)) {
            return Promise.resolve({
                granted: true,
                alreadyGranted: true,
                originPattern,
            });
        }

        const existing = pendingHostPermissionOrigins.get(originPattern);
        if (existing && existing.promise) {
            return existing.promise;
        }

        const requestId = createRequestId();
        const pending = createPendingHostPermissionRequest(requestId, originPattern);
        pendingHostPermissionOrigins.set(originPattern, pending);

        sendRuntimeMessage({
            type: "bcampx:start-host-permission-request",
            requestId,
            url,
            originPattern,
        })
            .then((payload) => {
                const result = getSuccessfulPayload(
                    payload,
                    "Could not open the host permission request.",
                    "result",
                );
                if (result && result.granted) {
                    if (result.originPattern) {
                        grantedHostOrigins.add(result.originPattern);
                    }
                    resolvePendingHostPermissionRequest(requestId, {
                        granted: true,
                        alreadyGranted: Boolean(result.alreadyGranted),
                        originPattern: result.originPattern || originPattern,
                    });
                    return;
                }

                if (result && result.opened) {
                    return;
                }

                resolvePendingHostPermissionRequest(requestId, {
                    granted: false,
                    alreadyGranted: false,
                    originPattern,
                });
            })
            .catch((error) => {
                rejectPendingHostPermissionRequest(
                    requestId,
                    normalizeExtensionError(error),
                );
            });

        return pending.promise;
    }

    function hasHostPermission(url) {
        const originPattern = normalizeCustomHostPermissionPattern(url);
        return Boolean(originPattern && grantedHostOrigins.has(originPattern));
    }

    function setupRuntimeMessageBridge() {
        if (
            !runtimeApi.runtime ||
            !runtimeApi.runtime.onMessage ||
            typeof runtimeApi.runtime.onMessage.addListener !== "function"
        ) {
            return;
        }

        runtimeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
            if (!message || !message.type) {
                return undefined;
            }

            if (message.type === "bcampx:host-permission-result") {
                handleHostPermissionResultMessage(message);
                return undefined;
            }

            if (message.type === "bcampx:open-settings") {
                if (typeof window !== "undefined" && window.top !== window) {
                    return undefined;
                }

                const opened = notifyOpenSettingsSubscribers();
                const payload = { ok: true, opened };
                if (runtimeApi && runtimeApi.kind === "browser") {
                    return Promise.resolve(payload);
                }
                if (typeof sendResponse === "function") {
                    try {
                        sendResponse(payload);
                    } catch (_error) {}
                }
                return false;
            }

            return undefined;
        });
    }

    function subscribeOpenSettings(callback) {
        if (typeof callback !== "function") {
            return () => {};
        }

        openSettingsSubscribers.add(callback);
        return () => {
            openSettingsSubscribers.delete(callback);
        };
    }

    function notifyOpenSettingsSubscribers() {
        let handled = false;
        openSettingsSubscribers.forEach((callback) => {
            try {
                if (callback() !== false) {
                    handled = true;
                }
            } catch (_error) {}
        });
        return handled;
    }

    function closeCurrentTab() {
        return closeExtensionTab(runtimeApi);
    }

    function setupStorageChangeBridge() {
        const storage = runtimeApi.storage;
        if (
            !storage ||
            !storage.onChanged ||
            typeof storage.onChanged.addListener !== "function"
        ) {
            return;
        }

        storage.onChanged.addListener((changes, areaName) => {
            if (areaName && areaName !== "local") {
                return;
            }

            Object.entries(changes || {}).forEach(([key, change]) => {
                const newValue = change ? change.newValue : undefined;
                const subscribers = storageKeySubscribers.get(key);
                if (subscribers && subscribers.size) {
                    subscribers.forEach((callback) => {
                        try {
                            callback(newValue);
                        } catch (_error) {}
                    });
                }

                if (storagePrefixSubscribers.size) {
                    storagePrefixSubscribers.forEach((prefixSubs, prefix) => {
                        if (!key.startsWith(prefix) || !prefixSubs.size) {
                            return;
                        }
                        prefixSubs.forEach((callback) => {
                            try {
                                callback(key, newValue);
                            } catch (_error) {}
                        });
                    });
                }
            });
        });
    }

    function subscribeStorageKey(key, callback) {
        const normalizedKey = String(key || "").trim();
        if (!normalizedKey || typeof callback !== "function") {
            return () => {};
        }

        let subscribers = storageKeySubscribers.get(normalizedKey);
        if (!subscribers) {
            subscribers = new Set();
            storageKeySubscribers.set(normalizedKey, subscribers);
        }

        subscribers.add(callback);
        return () => {
            subscribers.delete(callback);
            if (!subscribers.size) {
                storageKeySubscribers.delete(normalizedKey);
            }
        };
    }

    function subscribeStoragePrefix(prefix, callback) {
        const normalizedPrefix = String(prefix || "").trim();
        if (!normalizedPrefix || typeof callback !== "function") {
            return () => {};
        }

        let subscribers = storagePrefixSubscribers.get(normalizedPrefix);
        if (!subscribers) {
            subscribers = new Set();
            storagePrefixSubscribers.set(normalizedPrefix, subscribers);
        }

        subscribers.add(callback);
        return () => {
            subscribers.delete(callback);
            if (!subscribers.size) {
                storagePrefixSubscribers.delete(normalizedPrefix);
            }
        };
    }

    function handleHostPermissionResultMessage(message) {
        const requestId = String(message.requestId || "").trim();
        if (!requestId) {
            return;
        }

        const originPattern = normalizeCustomHostPermissionPattern(
            message.originPattern || "",
        );
        if (message.granted && originPattern) {
            grantedHostOrigins.add(originPattern);
        }

        if (!pendingHostPermissionRequests.has(requestId)) {
            return;
        }

        resolvePendingHostPermissionRequest(requestId, {
            granted: Boolean(message.granted),
            alreadyGranted: Boolean(message.alreadyGranted),
            originPattern,
            error: message.error ? String(message.error) : "",
        });
    }

    function createPendingHostPermissionRequest(requestId, originPattern) {
        const pending = {
            requestId,
            originPattern,
            timeoutId: 0,
            resolve: null,
            reject: null,
            promise: null,
        };

        pending.promise = new Promise((resolve, reject) => {
            pending.resolve = resolve;
            pending.reject = reject;
            pending.timeoutId = window.setTimeout(() => {
                rejectPendingHostPermissionRequest(
                    requestId,
                    new Error(
                        "Permission request timed out. Retry and approve access in the tab that opens.",
                    ),
                );
            }, HOST_PERMISSION_REQUEST_TIMEOUT_MS);
        });

        pendingHostPermissionRequests.set(requestId, pending);
        return pending;
    }

    function resolvePendingHostPermissionRequest(requestId, result) {
        const pending = clearPendingHostPermissionRequest(requestId);
        if (!pending) {
            return;
        }

        pending.resolve(result);
    }

    function rejectPendingHostPermissionRequest(requestId, error) {
        const pending = clearPendingHostPermissionRequest(requestId);
        if (!pending) {
            return;
        }

        pending.reject(error);
    }

    function clearPendingHostPermissionRequest(requestId) {
        const pending = pendingHostPermissionRequests.get(requestId);
        if (!pending) {
            return null;
        }

        pendingHostPermissionRequests.delete(requestId);
        if (pending.timeoutId) {
            window.clearTimeout(pending.timeoutId);
        }

        const byOrigin = pendingHostPermissionOrigins.get(pending.originPattern);
        if (byOrigin === pending) {
            pendingHostPermissionOrigins.delete(pending.originPattern);
        }

        return pending;
    }

    function refreshGrantedHostPermissions() {
        sendRuntimeMessage({ type: "bcampx:get-host-permissions" })
            .then((payload) => {
                const origins = getSuccessfulPayload(
                    payload,
                    "Host permission lookup failed.",
                    "origins",
                );
                grantedHostOrigins.clear();
                (origins || []).forEach((originPattern) => {
                    const normalized =
                        normalizeCustomHostPermissionPattern(originPattern);
                    if (normalized) {
                        grantedHostOrigins.add(normalized);
                    }
                });
            })
            .catch(() => {});
    }

    function getSuccessfulFetchResponse(payload) {
        const response = getSuccessfulPayload(
            payload,
            "Network request failed.",
            "response",
        );

        if (!response) {
            throw normalizeExtensionError(new Error("Network request failed."));
        }

        if (response.status < 200 || response.status >= 300) {
            throw new Error(`HTTP ${response.status}`);
        }

        return response;
    }

    function getSuccessfulPayload(payload, fallbackMessage, resultKey) {
        if (!payload || payload.ok !== true) {
            throw normalizeExtensionError(
                new Error(
                    payload && payload.error ? payload.error : fallbackMessage,
                ),
            );
        }

        if (!resultKey) {
            return payload;
        }

        return payload[resultKey];
    }

    function storageGet(key, fallback) {
        return callStorageMethod("get", [key]).then((items) => {
            if (!items || typeof items !== "object" || !(key in items)) {
                return fallback;
            }

            return items[key];
        });
    }

    function storageSet(key, value) {
        return callStorageMethod("set", { [key]: value }).then(() => {});
    }

    function storageGetByPrefix(prefix) {
        // Filter in the background so the page only receives the matching
        // records; a direct storage.get(null) would clone the whole local
        // storage (including the release cache) into the content script.
        return sendRuntimeMessage({
            type: "bcampx:storage-get-by-prefix",
            prefix,
        })
            .then((payload) => {
                if (!payload || payload.ok !== true) {
                    throw new Error(
                        (payload && payload.error) || "Storage read failed.",
                    );
                }
                return payload.values || {};
            })
            .catch(() =>
                callStorageMethod("get", null).then((items) => {
                    const values = {};
                    Object.keys(items || {}).forEach((key) => {
                        if (key.startsWith(prefix)) {
                            values[key] = items[key];
                        }
                    });
                    return values;
                }),
            );
    }

    function storageClearCache() {
        return sendRuntimeMessage({ type: "bcampx:storage-clear-cache" })
            .then((payload) => {
                const result = getSuccessfulPayload(
                    payload,
                    "Could not clear cached data.",
                    "result",
                );
                return {
                    removedCount: Math.max(
                        0,
                        Number(result && result.removedCount) || 0,
                    ),
                };
            })
            .catch(() =>
                callStorageMethod("get", null).then((items) => {
                    const cacheKeys = Object.keys(items || {}).filter(
                        isCacheStorageKey,
                    );
                    if (!cacheKeys.length) {
                        return { removedCount: 0 };
                    }
                    return callStorageMethod("remove", cacheKeys).then(() => ({
                        removedCount: cacheKeys.length,
                    }));
                }),
            );
    }

    function storageRemove(key) {
        return callStorageMethod("remove", key).then(() => {});
    }

    function storageRemoveMany(keys) {
        const normalized = Array.isArray(keys) ? keys.filter(Boolean) : [];
        if (!normalized.length) {
            return Promise.resolve();
        }
        return callStorageMethod("remove", normalized).then(() => {});
    }

    function sendRuntimeMessage(message) {
        return callExtensionApi(
            runtimeApi,
            runtimeApi && runtimeApi.runtime,
            "sendMessage",
            [message],
            {
                unavailableMessage: "Extension runtime messaging is unavailable.",
                transformError: normalizeExtensionError,
            },
        );
    }

    function callStorageMethod(methodName, payload) {
        return callExtensionApi(
            runtimeApi,
            runtimeApi && runtimeApi.storage && runtimeApi.storage.local,
            methodName,
            [payload],
            {
                unavailableMessage: `storage.local.${methodName} is unavailable.`,
                transformError: normalizeExtensionError,
            },
        );
    }

    function createRequestId() {
        return `bcampx-host-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 10)}`;
    }

    // The mapping lives in src/utils/host-errors.js and is generated into
    // extension.host-errors.js, so the advice this adapter shows is the same
    // advice the bundled core shows for the same failure.
    function describeHostError(message) {
        const api = globalThis.__BCAMPX_HOST_ERRORS__;
        return api && typeof api.describeHostError === "function"
            ? api.describeHostError(message)
            : "";
    }

    function normalizeExtensionError(error) {
        const message =
            error && error.message ? String(error.message) : String(error || "");
        const hostMessage = describeHostError(message);
        if (hostMessage) {
            return new Error(hostMessage);
        }

        return error instanceof Error ? error : new Error(message || "Extension error.");
    }
})();
