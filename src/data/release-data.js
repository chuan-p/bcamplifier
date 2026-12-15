import {
    CACHE_SCHEMA_VERSION,
    CONFIG,
    RELEASE_CACHE_PREFIX,
    RELEASE_SUPPORTER_COUNT_CACHE_PREFIX,
    STATE,
} from "../state.js";
import { createConcurrencyLimiter } from "../utils/async.js";
import {
    incrementDebugCounter,
    markDebugState,
    parseJsonAttribute,
} from "../utils/dom.js";
import { TAG_INDEX_PACING_HOOKS } from "../utils/hooks.js";
import {
    canUseExternalHostMethod,
    getExternalHostApi,
    getHostRequestOptions,
    isMissingCustomDomainHostPermissionError,
} from "../utils/host-bridge.js";
import { storageGet, storageSet, trackReleaseCacheEntry } from "../utils/storage.js";
import {
    attrContent,
    cleanText,
    hasVisibleEnhancements,
    metaContent,
} from "../utils/text-format.js";
import {
    firstPositiveNumber,
    isBandcampReleaseUrl,
    normalizeReleaseItemType,
    normalizeReleaseUrl,
} from "../utils/url.js";
import {
    countUniqueSupporters,
    createEmptyReleaseData,
    createTrackData,
    extractReleaseWishlistActionContext,
    getSupporterUniqueKey,
    htmlToDocument,
    needsDescriptionFormatRefresh,
    needsTrackRefresh,
    normalizeNonNegativeInteger,
    normalizeReleaseData,
    normalizeSupporterItemType,
    parseReleasePage,
    parseTralbumData,
    readViewerKeyFromDocument,
    resolveReleaseTitle,
} from "./release-parser.js";

export {
    createEmptyReleaseData,
    createTrackData,
    extractReleaseWishlistActionContext,
    htmlToDocument,
    normalizeReleaseData,
    normalizeSupporterItemType,
    parseJsonAttribute,
    parseReleasePage,
    parseTralbumData,
    resolveReleaseTitle,
};

const WISHLIST_CONTEXT_MEMORY_TTL_MS = 5 * 60 * 1000;
const WISHLIST_CONTEXT_MEMORY_MAX_ENTRIES = 100;

const releaseDataState = {
    pendingReleaseRequests: new Map(),
    releaseViewerKey: undefined,
    pageFreshTrackReleaseKeys: new Set(),
    pendingSupporterCountRequests: new Map(),
    wishlistActionContexts: new Map(),
};

function rememberReleaseWishlistContext(urls, doc, viewerKey) {
    const context = extractReleaseWishlistActionContext(doc);
    if (
        !context ||
        !context.canToggle ||
        (!context.crumbs.collect_item_cb && !context.crumbs.uncollect_item_cb)
    ) {
        return;
    }

    const entry = {
        ...context,
        crumbs: { ...context.crumbs },
        viewerKey: cleanText(viewerKey || ""),
        fetchedAt: Date.now(),
    };
    const cache = releaseDataState.wishlistActionContexts;
    const normalizedUrls = Array.from(
        new Set(
            (Array.isArray(urls) ? urls : [urls])
                .map((url) => normalizeReleaseUrl(url || ""))
                .filter(Boolean),
        ),
    );
    for (const url of normalizedUrls) {
        cache.delete(url);
        cache.set(url, {
            ...entry,
            crumbs: { ...entry.crumbs },
        });
    }
    while (cache.size > WISHLIST_CONTEXT_MEMORY_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        cache.delete(oldest);
    }
}

export function getFreshReleaseWishlistContext(releaseUrl) {
    const normalized = normalizeReleaseUrl(releaseUrl || "");
    if (!normalized) {
        return null;
    }

    const entry = releaseDataState.wishlistActionContexts.get(normalized);
    if (!entry) {
        return null;
    }

    if (Date.now() - Number(entry.fetchedAt || 0) > WISHLIST_CONTEXT_MEMORY_TTL_MS) {
        releaseDataState.wishlistActionContexts.delete(normalized);
        return null;
    }

    const currentViewerKey = cleanText(getReleaseViewerKey());
    if (
        entry.viewerKey &&
        currentViewerKey &&
        entry.viewerKey !== currentViewerKey
    ) {
        releaseDataState.wishlistActionContexts.delete(normalized);
        return null;
    }

    return entry;
}

export function consumeReleaseWishlistContext(
    releaseUrl,
    usedCrumbKey,
    nextActive,
) {
    const normalized = normalizeReleaseUrl(releaseUrl || "");
    const entry = normalized
        ? releaseDataState.wishlistActionContexts.get(normalized)
        : null;
    if (!entry) {
        return;
    }

    if (usedCrumbKey && entry.crumbs) {
        entry.crumbs[usedCrumbKey] = "";
    }
    if (typeof nextActive === "boolean") {
        entry.isWishlisted = nextActive;
    }
    if (
        !entry.crumbs ||
        (!entry.crumbs.collect_item_cb && !entry.crumbs.uncollect_item_cb)
    ) {
        releaseDataState.wishlistActionContexts.delete(normalized);
    }
}

export function clearReleaseWishlistContext(releaseUrl) {
    const normalized = normalizeReleaseUrl(releaseUrl || "");
    if (normalized) {
        releaseDataState.wishlistActionContexts.delete(normalized);
    }
}

export async function getReleaseData(releaseInput) {
    const requestContext = normalizeReleaseRequestContext(releaseInput);
    const cacheKey = getReleaseCacheKey(requestContext.releaseUrl);
    const cached = await storageGet(cacheKey, null);
    let normalizedCached =
        cached && typeof cached === "object"
            ? normalizeReleaseData(cached, {
                  descriptionSanitized:
                      Number(cached.schemaVersion) === CACHE_SCHEMA_VERSION,
              })
            : null;

    // "You own this" and the ownership link are answers about the signed-in
    // account, not about the release. A cache entry written for another
    // account (or for the anonymous side of the same browser) must not be
    // shown as this account's purchase state.
    const viewerKey = getReleaseViewerKey();
    const cachedViewerKey = cleanText(cached && cached.viewerKey);
    // Account fields may be shown only when both sides name the same
    // viewer. A missing viewer on either side is unconfirmed, not a match:
    // an anonymous visit must not inherit ownership from a signed-in visit.
    // A missing viewer also must not force a fetch for an entry that has no
    // account fields at all (see below).
    // A viewer mismatch only matters when the entry actually carries
    // account state. An entry with no ownership/download fields has
    // nothing to recover; refetching it on every logged-in visit would be
    // one page request per card for no benefit.
    const cachedHasAccountFields =
        hasAccountScopedReleaseFields(normalizedCached);
    // An entry with account fields but no viewer key (a response that
    // could not name its viewer) is never safe to attribute to the current
    // account. Treat "missing cached viewer" and "missing
    // current viewer" as mismatches too; otherwise an anonymous visit can
    // display ownership written by a signed-in visit.
    const accountScopeMismatch = Boolean(
        cached &&
            typeof cached === "object" &&
            cachedHasAccountFields &&
            (!cachedViewerKey ||
                !cleanText(viewerKey) ||
                cachedViewerKey !== viewerKey),
    );
    // The entry carries purchase state this page cannot confirm. Serve the
    // stripped copy right away and recover the account fields in the
    // background instead of blocking the card on a request every visit.
    requestContext.viewerRefreshPending = accountScopeMismatch;
    if (accountScopeMismatch && normalizedCached) {
        normalizedCached = stripAccountScopedReleaseFields(normalizedCached);
    }
    // An entry written by an older description format still gets a
    // background refresh, but it must not hide the card while that request
    // runs. The render path already knows how to keep a cached snapshot
    // visible until the refreshed data arrives.
    requestContext.descriptionRefreshPending = Boolean(
        normalizedCached &&
            needsDescriptionFormatRefresh(normalizedCached),
    );
    if (accountScopeMismatch) {
        markDebugState(
            "data-bcampx-release-viewer",
            cleanText(viewerKey) ? "other" : "unknown",
        );
        incrementDebugCounter(
            "data-bcampx-release-viewer-refresh-count",
        );
    }

    const freshCache =
        isFreshReleaseCache(cached) &&
        requestContext.forceRefresh !== true;
    if (freshCache) {
        const shouldRefresh =
            accountScopeMismatch ||
            shouldRefreshCachedRelease(
                cached,
                normalizedCached,
                requestContext,
                cacheKey,
            );
        if (!shouldRefresh) {
            return { data: normalizedCached, fromCache: true, stale: false };
        }
    }

    const pending = releaseDataState.pendingReleaseRequests.get(cacheKey);
    if (pending) {
        if (
            shouldServeCachedReleaseWhileRefreshing(
                requestContext,
                cached,
                normalizedCached,
            )
        ) {
            return buildRefreshingCachedReleaseResult(
                normalizedCached,
                pending,
            );
        }
        return pending;
    }

    const request = enqueueReleaseFetch(async () => {
        try {
            const resolvedRequest = await resolveReleaseRequestContext(
                requestContext,
            );
            const htmlOrDoc =
                resolvedRequest.doc ||
                (typeof resolvedRequest.html === "string"
                    ? resolvedRequest.html
                    : await requestHtml(resolvedRequest.fetchUrl));
            const parsedDoc = htmlToDocument(htmlOrDoc);
            const data = normalizeReleaseData(
                parseReleasePage(parsedDoc, resolvedRequest.releaseUrl),
                { descriptionSanitized: true },
            );
            rememberReleaseWishlistContext(
                [requestContext.releaseUrl, resolvedRequest.releaseUrl],
                parsedDoc,
                data.viewerKey,
            );
            const cacheValue = buildReleaseCacheValue(data);

            // A 200 response that parses to nothing (a challenge page, an
            // error page served with 200, a truncated body) must not
            // become the next week's answer for this release. Keep it for
            // this request only and let the next visit try again.
            if (isCacheableReleaseValue(cacheValue)) {
                await storageSet(cacheKey, cacheValue);
                void trackReleaseCacheEntry(cacheKey).catch(() => {});
                if (hasPlayableTracks(cacheValue)) {
                    releaseDataState.pageFreshTrackReleaseKeys.add(cacheKey);
                }
            } else {
                markDebugState(
                    "data-bcampx-release-uncached",
                    normalizeReleaseUrl(resolvedRequest.releaseUrl || ""),
                );
            }
            return { data: cacheValue, fromCache: false, stale: false };
        } catch (error) {
            if (hasVisibleEnhancements(normalizedCached)) {
                return {
                    data: normalizedCached,
                    fromCache: true,
                    stale: true,
                    fallbackError: error,
                };
            }
            throw error;
        }
    });

    releaseDataState.pendingReleaseRequests.set(cacheKey, request);
    const clearPendingRequest = () => {
        if (releaseDataState.pendingReleaseRequests.get(cacheKey) === request) {
            releaseDataState.pendingReleaseRequests.delete(cacheKey);
        }
    };
    request.then(clearPendingRequest, clearPendingRequest);

    if (
        freshCache &&
        shouldServeCachedReleaseWhileRefreshing(
            requestContext,
            cached,
            normalizedCached,
        )
    ) {
        return buildRefreshingCachedReleaseResult(
            normalizedCached,
            request,
        );
    }

    return request;
}

function buildRefreshingCachedReleaseResult(data, refreshPromise) {
    return {
        data,
        fromCache: true,
        stale: false,
        refreshingTracks: true,
        refreshPromise,
    };
}

function shouldServeCachedReleaseWhileRefreshing(
    requestContext,
    rawData,
    normalizedData,
) {
    const serveCached =
        requestContext &&
        (requestContext.allowCachedTrackSnapshot === true ||
            requestContext.viewerRefreshPending === true ||
            requestContext.descriptionRefreshPending === true);
    return Boolean(
        serveCached &&
            rawData &&
            normalizedData &&
            isFreshReleaseCache(rawData) &&
            hasVisibleEnhancements(normalizedData),
    );
}

const releaseFetchLimiter = createConcurrencyLimiter(
    () => CONFIG.maxConcurrentFetches,
);
const supporterCountFetchLimiter = createConcurrencyLimiter(
    () => CONFIG.maxConcurrentSupporterCountFetches,
);

function enqueueReleaseFetch(task) {
    return releaseFetchLimiter(task);
}

function getReleaseCacheKey(releaseUrl) {
    return `${RELEASE_CACHE_PREFIX}${releaseUrl}`;
}

function getReleaseSupporterCountCacheKey(releaseUrl) {
    return `${RELEASE_SUPPORTER_COUNT_CACHE_PREFIX}${releaseUrl}`;
}

function normalizeReleaseRequestContext(releaseInput) {
    if (releaseInput && typeof releaseInput === "object") {
        return {
            releaseUrl: normalizeReleaseUrl(releaseInput.releaseUrl || ""),
            itemId: firstPositiveNumber(releaseInput.itemId),
            itemType: normalizeReleaseItemType(
                releaseInput.itemType,
                releaseInput.releaseUrl || "",
            ),
            requirePageFreshTracks:
                releaseInput.requirePageFreshTracks === true,
            allowCachedTrackSnapshot:
                releaseInput.allowCachedTrackSnapshot === true,
            forceFreshTracks: releaseInput.forceFreshTracks === true,
            forceRefresh: releaseInput.forceRefresh === true,
        };
    }

    return {
        releaseUrl: normalizeReleaseUrl(releaseInput || ""),
        itemId: 0,
        itemType: normalizeReleaseItemType("", releaseInput || ""),
        requirePageFreshTracks: false,
        allowCachedTrackSnapshot: false,
        forceFreshTracks: false,
        forceRefresh: false,
    };
}

async function resolveReleaseRequestContext(requestContext) {
    const normalizedContext = normalizeReleaseRequestContext(requestContext);
    if (isBandcampReleaseUrl(normalizedContext.releaseUrl)) {
        return {
            releaseUrl: normalizedContext.releaseUrl,
            fetchUrl: normalizedContext.releaseUrl,
        };
    }

    let directFetchError = null;
    try {
        const directFetchResult =
            await tryResolveCustomDomainReleaseRequestContext(
                normalizedContext,
            );
        if (directFetchResult) {
            return directFetchResult;
        }
    } catch (error) {
        directFetchError = error;
    }

    if (isMissingCustomDomainHostPermissionError(directFetchError)) {
        throw directFetchError;
    }

    if (directFetchError) {
        throw directFetchError;
    }

    throw new Error("Custom-domain Bandcamp release could not be resolved.");
}

async function tryResolveCustomDomainReleaseRequestContext(requestContext) {
    const releaseUrl = normalizeReleaseUrl(
        requestContext && requestContext.releaseUrl,
    );
    if (!releaseUrl || isBandcampReleaseUrl(releaseUrl)) {
        return null;
    }

    const html = await requestHtml(releaseUrl);
    const doc = htmlToDocument(html);
    return {
        releaseUrl: extractReleaseCanonicalUrl(doc, releaseUrl),
        fetchUrl: releaseUrl,
        doc,
    };
}

function extractReleaseCanonicalUrl(htmlOrDoc, fallbackUrl = "") {
    const doc = htmlToDocument(htmlOrDoc);
    const candidates = [
        attrContent(doc, 'link[rel="canonical"]', "href"),
        metaContent(doc, 'meta[property="og:url"]'),
        metaContent(doc, 'meta[name="twitter:url"]'),
    ];

    for (const candidate of candidates) {
        const normalized = normalizeReleaseUrl(candidate);
        if (normalized) {
            return normalized;
        }
    }

    return normalizeReleaseUrl(fallbackUrl);
}

function buildReleaseCacheValue(data) {
    const viewerKey =
        cleanText(data && data.viewerKey) || getReleaseViewerKey();
    const value = {
        ...data,
        schemaVersion: CACHE_SCHEMA_VERSION,
        fetchedAt: Date.now(),
        // Which viewer this entry's account fields belong to. Empty means
        // anonymous. A reader with a different identity drops those fields
        // and refetches instead of trusting them.
        viewerKey,
    };

    // If the response could not be tied to a viewer, account-scoped state
    // cannot be attributed to anyone. Persisting it would let the next
    // account read another account's purchase state, so strip those fields
    // before storing the release metadata itself.
    if (!viewerKey && hasAccountScopedReleaseFields(value)) {
        return stripAccountScopedReleaseFields(value);
    }

    return value;
}

export function valueClaimsOwnership(data) {
    return Boolean(
        (data && /^you own this$/i.test(cleanText(data.digitalPrice))) ||
            cleanText(data && data.digitalOwnershipUrl),
    );
}

// The fields that describe the signed-in account's relationship to the
// release rather than the release itself. They are what a different viewer
// must not see, and what a background refresh is worth spending a request
// on when the current page cannot confirm the viewer.
export function hasAccountScopedReleaseFields(data) {
    return Boolean(
        data &&
            (valueClaimsOwnership(data) ||
                cleanText(data.digitalDownloadUrl) ||
                (data.wishlistState &&
                    typeof data.wishlistState === "object")),
    );
}

// Anything a real release page yields (even a sparse one) carries at least
// a title, an artist, a track or a tag. Requiring one keeps an empty parse
// from being cached for the full TTL.
export function isCacheableReleaseValue(value) {
    if (!value || typeof value !== "object") {
        return false;
    }

    return Boolean(
        cleanText(value.title) ||
            cleanText(value.artist) ||
            cleanText(value.description) ||
            (Array.isArray(value.tracks) && value.tracks.length) ||
            (Array.isArray(value.tags) && value.tags.length),
    );
}

function getReleaseViewerKey() {
    if (releaseDataState.releaseViewerKey !== undefined) {
        return releaseDataState.releaseViewerKey;
    }

    let viewerKey = "";
    try {
        viewerKey = readViewerKeyFromDocument(document);
    } catch (_error) {
        viewerKey = "";
    }

    // Only remember a miss once the document has been parsed. Caching ""
    // during parsing would make every later cache entry look like it
    // belongs to a different viewer.
    const parsed =
        typeof document === "object" &&
        document &&
        document.readyState &&
        document.readyState !== "loading";
    if (viewerKey || parsed) {
        releaseDataState.releaseViewerKey = viewerKey;
    }
    return viewerKey;
}


export function stripAccountScopedReleaseFields(data) {
    if (!data || typeof data !== "object") {
        return data;
    }

    const stripped = {
        ...data,
        digitalPrice: "",
        digitalOwnershipUrl: "",
        digitalDownloadUrl: "",
    };
    if (Object.prototype.hasOwnProperty.call(stripped, "wishlistState")) {
        delete stripped.wishlistState;
    }
    return stripped;
}

function isFreshReleaseCache(value) {
    return Boolean(
        value &&
        value.fetchedAt &&
        Date.now() - value.fetchedAt < CONFIG.cacheTtlMs,
    );
}

function shouldRefreshCachedRelease(
    rawData,
    normalizedData,
    requestContext,
    cacheKey,
) {
    // A caller that knows the cached stream is dead (a preview URL that
    // failed to play) must never be served that snapshot again, even while
    // it is still within the TTL.
    if (requestContext && requestContext.forceFreshTracks === true) {
        return true;
    }
    if (!isCacheableReleaseValue(normalizedData)) {
        return true;
    }
    return (
        needsTrackRefresh(normalizedData) ||
        needsTrackSnapshotRefresh(
            rawData,
            normalizedData,
            requestContext,
            cacheKey,
        ) ||
        needsDescriptionFormatRefresh(normalizedData) ||
        needsSupporterSnapshotRefresh(rawData, normalizedData)
    );
}

function needsTrackSnapshotRefresh(
    rawData,
    normalizedData,
    requestContext,
    cacheKey,
) {
    if (
        !hasPlayableTracks(normalizedData) ||
        !rawData ||
        !rawData.fetchedAt
    ) {
        return false;
    }

    if (
        requestContext &&
        requestContext.requirePageFreshTracks === true &&
        !releaseDataState.pageFreshTrackReleaseKeys.has(cacheKey)
    ) {
        return true;
    }

    const ttlMs = Math.max(0, Number(CONFIG.trackCacheTtlMs) || 0);
    return ttlMs > 0 && Date.now() - Number(rawData.fetchedAt) >= ttlMs;
}

export function hasPlayableTracks(data) {
    return Boolean(
        data &&
            Array.isArray(data.tracks) &&
            data.tracks.some((track) => track && track.streamUrl),
    );
}

function needsSupporterSnapshotRefresh(rawData, normalizedData) {
    if (
        !CONFIG.showCollectionCounts ||
        !normalizedData ||
        !normalizedData.supporterCount ||
        !rawData ||
        !rawData.fetchedAt
    ) {
        return false;
    }

    const ttlMs = Math.max(
        0,
        Number(CONFIG.supporterCountCacheTtlMs) || 0,
    );
    return ttlMs > 0 && Date.now() - Number(rawData.fetchedAt) >= ttlMs;
}

function requestText(url, options = {}) {
    const externalMethod = options.externalMethod || "requestHtml";
    if (canUseExternalHostMethod(externalMethod)) {
        return Promise.resolve(
            getExternalHostApi()[externalMethod](
                url,
                getHostRequestOptions(options),
            ),
        );
    }

    return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest !== "function") {
            reject(new Error("GM_xmlhttpRequest is not available."));
            return;
        }

        const includeCredentials = options.credentials === "include";
        GM_xmlhttpRequest({
            method: options.method || "GET",
            url,
            data: options.data,
            timeout: CONFIG.fetchTimeoutMs,
            // Firefox's Tampermonkey honours `anonymous` where some
            // versions ignore `withCredentials`; set both so the signed-in
            // session is used when requested.
            withCredentials: includeCredentials,
            anonymous: !includeCredentials,
            headers: options.headers,
            onload: (response) => {
                if (response.status >= 200 && response.status < 300) {
                    resolve(response.responseText || "");
                    return;
                }

                reject(new Error(`HTTP ${response.status}`));
            },
            onerror: () => reject(new Error("Network request failed.")),
            ontimeout: () =>
                reject(new Error("Network request timed out.")),
        });
    });
}

export function requestHtml(url) {
    return requestText(url, {
        externalMethod: "requestHtml",
        credentials: "include",
        headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
    });
}

export function requestJson(url, options = {}) {
    if (canUseExternalHostMethod("requestJson")) {
        return Promise.resolve(
            getExternalHostApi().requestJson(
                url,
                getHostRequestOptions(options),
            ),
        );
    }

    return requestText(url, {
        ...options,
        headers: options.headers || {
            Accept: "application/json, text/javascript, */*; q=0.01",
        },
    }).then((responseText) => {
        try {
            return JSON.parse(responseText || "null");
        } catch (_error) {
            throw new Error("Invalid JSON response.");
        }
    });
}


export async function getExactReleaseSupporterCount(releaseData, options = {}) {
    const state = normalizeReleaseSupporterState(releaseData);
    if (!state.url || !state.count) {
        return {
            count: 0,
            isExact: true,
            moreAvailable: false,
            nextToken: "",
        };
    }

    if (state.isExact || !state.moreAvailable) {
        return {
            count: state.count,
            isExact: true,
            moreAvailable: false,
            nextToken: "",
        };
    }

    const cacheKey = getReleaseSupporterCountCacheKey(state.url);
    const cached = await storageGet(cacheKey, null);
    if (!options.forceRefresh && isFreshReleaseSupporterCountCache(cached)) {
        return {
            count: normalizeNonNegativeInteger(cached.count),
            isExact: cached.isExact === true,
            moreAvailable: false,
            nextToken: "",
        };
    }

    const pending = releaseDataState.pendingSupporterCountRequests.get(cacheKey);
    if (pending) {
        return pending;
    }

    const request = enqueueSupporterCountFetch(
        async () => {
            const result = await fetchExactReleaseSupporterCount(
                state,
                options,
            );
            if (result && result.isExact) {
                await storageSet(cacheKey, {
                    count: result.count,
                    isExact: true,
                    fetchedAt: Date.now(),
                    schemaVersion: CACHE_SCHEMA_VERSION,
                });
                void trackReleaseCacheEntry(cacheKey).catch(() => {});
            }
            return result;
        },
        { priority: options.forceRefresh === true },
    );

    releaseDataState.pendingSupporterCountRequests.set(cacheKey, request);
    try {
        return await request;
    } finally {
        if (releaseDataState.pendingSupporterCountRequests.get(cacheKey) === request) {
            releaseDataState.pendingSupporterCountRequests.delete(cacheKey);
        }
    }
}

function enqueueSupporterCountFetch(task, options = {}) {
    return supporterCountFetchLimiter(task, options);
}

async function fetchExactReleaseSupporterCount(state, options = {}) {
    if (!state.itemId || !state.itemType || !state.nextToken) {
        return {
            count: state.count,
            isExact: false,
            moreAvailable: state.moreAvailable === true,
            nextToken: state.nextToken,
        };
    }

    const apiUrl = getReleaseSupporterCountApiUrl(state.url);
    if (!apiUrl) {
        return {
            count: state.count,
            isExact: false,
            moreAvailable: state.moreAvailable === true,
            nextToken: state.nextToken,
        };
    }

    const maxExactCount = options.ignoreLimit
        ? 0
        : normalizeNonNegativeInteger(CONFIG.maxSupporterExactCount);
    // Even an unbounded refresh needs a hard ceiling so a single click
    // cannot issue an unbounded number of requests, and so a server that
    // keeps reporting more_available without advancing its token cannot
    // loop forever.
    const maxPages = Math.max(
        1,
        normalizeNonNegativeInteger(CONFIG.maxSupporterRefreshPages) || 1,
    );
    let count = state.count;
    let token = state.nextToken;
    let moreAvailable = state.moreAvailable;
    let pagesFetched = 0;
    let serverReportsMore = false;

    if (maxExactCount && count >= maxExactCount) {
        return buildReleaseSupporterCountResult(count, false, {
            moreAvailable,
            nextToken: token,
        });
    }

    while (moreAvailable && token) {
        if (pagesFetched >= maxPages) {
            serverReportsMore = true;
            break;
        }

        pagesFetched += 1;
        const response = await requestReleaseSupporterCountPage(apiUrl, {
            tralbum_type: state.itemType,
            tralbum_id: state.itemId,
            token,
            count: CONFIG.supporterCountPageSize,
        });

        const results =
            response && Array.isArray(response.results)
                ? response.results
                : [];
        count += results.length;
        moreAvailable = Boolean(response && response.more_available);
        serverReportsMore = moreAvailable;

        const previousToken = token;
        const last = results[results.length - 1];
        token = cleanText(last && last.token);
        if (!results.length) {
            // An empty page that still claims more results cannot be
            // trusted as an exact total.
            moreAvailable = false;
        } else if (token && token === previousToken) {
            // The API stopped advancing its cursor, so the pages seen so
            // far are not a trustworthy complete total.
            moreAvailable = false;
            serverReportsMore = true;
        }

        if (maxExactCount && count >= maxExactCount) {
            break;
        }

        if (moreAvailable && CONFIG.supporterCountPageDelayMs > 0) {
            await waitForSupporterCountPageDelay(
                CONFIG.supporterCountPageDelayMs,
            );
        }
    }

    return buildReleaseSupporterCountResult(
        count,
        !moreAvailable && !serverReportsMore,
        {
            moreAvailable,
            nextToken: token,
        },
    );
}

async function requestReleaseSupporterCountPage(apiUrl, payload) {
    const retryCount = Math.max(
        0,
        Math.floor(Number(CONFIG.supporterCountRequestRetries) || 0),
    );
    const retryDelayMs = Math.max(
        0,
        Math.floor(Number(CONFIG.supporterCountRetryDelayMs) || 0),
    );
    let lastError = null;

    for (let attempt = 0; attempt <= retryCount; attempt += 1) {
        try {
            return await requestJson(apiUrl, {
                method: "POST",
                credentials: "include",
                headers: {
                    Accept: "application/json, text/javascript, */*; q=0.01",
                    "Content-Type": "application/json",
                },
                data: JSON.stringify(payload),
            });
        } catch (error) {
            lastError = error;
            if (
                attempt >= retryCount ||
                TAG_INDEX_PACING_HOOKS.isRateLimitError(error)
            ) {
                break;
            }
            await waitForSupporterCountPageDelay(
                retryDelayMs * (attempt + 1),
            );
        }
    }

    throw lastError || new Error("Supporter count request failed.");
}

function buildReleaseSupporterCountResult(count, isExact, state = {}) {
    const normalizedCount = normalizeNonNegativeInteger(count);
    const exact = isExact === true;

    return {
        count: normalizedCount,
        isExact: exact,
        moreAvailable: !exact && state.moreAvailable === true,
        nextToken: exact ? "" : cleanText(state.nextToken || ""),
    };
}

function waitForSupporterCountPageDelay(delayMs) {
    return new Promise((resolve) => {
        window.setTimeout(resolve, Math.max(0, delayMs));
    });
}

function isFreshReleaseSupporterCountCache(value) {
    return Boolean(
            value &&
            value.schemaVersion === CACHE_SCHEMA_VERSION &&
            value.isExact === true &&
            normalizeNonNegativeInteger(value.count) > 0 &&
            value.fetchedAt &&
            Date.now() - value.fetchedAt <
                CONFIG.supporterCountCacheTtlMs,
    );
}

function getReleaseSupporterCountApiUrl(releaseUrl) {
    try {
        const url = new URL(releaseUrl, window.location.href);
        return `${url.origin}/api/tralbumcollectors/2/thumbs`;
    } catch (_error) {
        return "";
    }
}

function normalizeReleaseSupporterState(data) {
    const source = data && typeof data === "object" ? data : {};
    return {
        url: normalizeReleaseUrl(source.url || ""),
        count: normalizeNonNegativeInteger(source.supporterCount),
        isExact: source.supporterCountIsExact === true,
        moreAvailable: source.supporterMoreAvailable === true,
        nextToken: cleanText(source.supporterNextToken || ""),
        itemId: normalizeNonNegativeInteger(source.supporterItemId),
        itemType: normalizeSupporterItemType(source.supporterItemType),
    };
}


export function rememberTracklistCacheEntry(cache, key, entry) {
    if (!cache || !key || !entry || typeof cache.set !== "function") {
        return;
    }

    cache.set(key, entry);
    const max = Math.max(
        50,
        Number(CONFIG.apiTrackCacheMaxEntries) || 500,
    );
    if (cache.size <= max) {
        return;
    }

    const ttl = Number(CONFIG.apiTrackCacheTtlMs) || 0;
    const now = Date.now();
    Array.from(cache.entries()).forEach(([cachedKey, value]) => {
        if (cache.size <= max) {
            return;
        }
        if (!value || !value.ts || (ttl && now - Number(value.ts) > ttl)) {
            cache.delete(cachedKey);
        }
    });
    while (cache.size > max) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        cache.delete(oldest);
    }
}

function getApiReleaseTralbumKey(release) {
    const bandId = Number(release && release.bandId) || 0;
    const tralbumId = Number(release && release.tralbumId) || 0;
    if (!bandId || !tralbumId) {
        return "";
    }
    const type = release.tralbumType === "t" ? "t" : "a";
    return `${type}${tralbumId}:${bandId}`;
}

export function fetchApiReleaseTracklist(release) {
    const key = getApiReleaseTralbumKey(release);
    if (!key) {
        return Promise.resolve(null);
    }

    // The tag index already downloaded this release's tracklist. Serve it
    // before honouring a backoff: a cached answer needs no request, and
    // blocking it left tag results without a tracklist while indexing was
    // cooling down.
    const cache = STATE.apiReleaseTrackCache;
    const cached = cache.get(key);
    if (
        cached &&
        Date.now() - cached.ts <
            (Number(CONFIG.apiTrackCacheTtlMs) || 0)
    ) {
        return cached.promise;
    }

    const cooldownUntil = Number(STATE.tagIndexCooldownUntil) || 0;
    if (cooldownUntil > Date.now()) {
        // We are backing off Bandcamp: do not add card-level requests.
        return Promise.resolve(null);
    }
    if (cooldownUntil) {
        STATE.tagIndexCooldownUntil = 0;
        STATE.tagIndexRateLimited = false;
    }

    const bandId = Number(release.bandId);
    const tralbumId = Number(release.tralbumId);
    const type = release.tralbumType === "t" ? "t" : "a";
    const url =
        "https://bandcamp.com/api/mobile/24/tralbum_details" +
        `?band_id=${encodeURIComponent(String(bandId))}` +
        `&tralbum_id=${encodeURIComponent(String(tralbumId))}` +
        `&tralbum_type=${encodeURIComponent(type)}`;

    // The card-level tracklist call shares the index turnstile, so a search
    // while indexing is running cannot double the request rate.
    const promise = TAG_INDEX_PACING_HOOKS.waitTurn()
        .then(() =>
            requestJson(url, {
                credentials: "include",
                headers: {
                    Accept: "application/json, text/javascript, */*; q=0.01",
                },
            }),
        )
        .then((data) => {
            if (!data || typeof data !== "object" || data.error) {
                return null;
            }

            const tracks = (Array.isArray(data.tracks) ? data.tracks : [])
                .map((track) =>
                    createTrackData(
                        track && track.title,
                        track && track.track_id,
                        track &&
                            track.streaming_url &&
                            track.streaming_url["mp3-128"],
                        track && track.duration,
                        track && track.track_url,
                    ),
                )
                .filter(Boolean);
            if (!tracks.length) {
                return null;
            }

            return {
                tracks,
                description: cleanText(data.about || ""),
                title: cleanText(data.title || ""),
                artist: cleanText(
                    data.tralbum_artist ||
                        (data.band && data.band.name) ||
                        "",
                ),
            };
        })
        .catch((error) => {
            if (TAG_INDEX_PACING_HOOKS.isRateLimitError(error)) {
                void TAG_INDEX_PACING_HOOKS.activateCooldown("tracklist");
            }
            return null;
        });

    // Cache the promise, not the value: several cards can ask for the same
    // release (feed card + native block) and only one request goes out.
    if (cache) {
        const record = { ts: Date.now(), promise };
        rememberTracklistCacheEntry(cache, key, record);
        const forgetOnFailure = () => {
            if (cache.get(key) === record) {
                cache.delete(key);
            }
        };
        promise.then((value) => {
            if (!value) {
                forgetOnFailure();
            }
        }, forgetOnFailure);
    }
    return promise;
}
