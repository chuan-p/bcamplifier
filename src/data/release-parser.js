import { CONFIG } from "../state.js";
import { parseJsonAttribute } from "../utils/dom.js";
import { resolveFanIdFromPageState } from "../utils/page.js";
import {
    attrContent,
    cleanText,
    cleanTitle,
    decodeJsString,
    extractDescriptionHtml,
    firstString,
    isLikelyTracklistDescription,
    isLikelyTracklistHtml,
    isLikelyTracklistText,
    metaContent,
    normalizedText,
    parseHtmlDocument,
    plainTextToDescriptionHtml,
    queryTexts,
    sanitizeDescriptionHtml,
    textContent,
    truncate,
    uniqueStrings,
} from "../utils/text-format.js";
import { isBandcampFanProfileUrl } from "../utils/url.js";

export function extractReleaseViewerKey(documentFromHtml) {
    if (!documentFromHtml || typeof documentFromHtml.querySelectorAll !== "function") {
        return "";
    }

    return readViewerKeyFromDocument(documentFromHtml);
}

// A page can carry more than one pagedata blob (the profile page ships the
// fan data in one and the identity in another), so look through all of
// them instead of trusting the first element in document order.
export function readViewerKeyFromDocument(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
        return "";
    }

    const nodes = Array.from(
        doc.querySelectorAll("#pagedata[data-blob], #pagedata"),
    );
    for (const node of nodes) {
        const pageData = parseJsonAttribute(node, "data-blob");
        if (!pageData || typeof pageData !== "object") {
            continue;
        }
        const fanId =
            pageData.identities &&
            pageData.identities.fan &&
            pageData.identities.fan.id;
        const fallbackFanId =
            (pageData.fan_info && pageData.fan_info.fan_id) ||
            (pageData.current_fan &&
                (pageData.current_fan.fan_id ||
                    pageData.current_fan.id));
        // On the owner's own profile the page fan is the signed-in fan.
        // `fan_data` describes the profile owner, so it is only usable
        // when the page itself says it belongs to the current viewer.
        const ownProfileFanId =
            pageData.fan_data &&
            pageData.fan_data.is_own_page === true
                ? pageData.fan_data.fan_id || pageData.fan_data.id
                : 0;
        const normalized =
            Number(fanId || fallbackFanId || ownProfileFanId) || 0;
        if (normalized) {
            return `fan:${normalized}`;
        }
    }

    return "";
}

export function htmlToDocument(htmlOrDoc) {
    if (htmlOrDoc && typeof htmlOrDoc.querySelector === "function") {
        return htmlOrDoc;
    }
    return (
        parseHtmlDocument(htmlOrDoc || "") ||
        new DOMParser().parseFromString(htmlOrDoc || "", "text/html")
    );
}

function normalizeWishlistItemType(rawType) {
    return String(rawType || "track")
        .trim()
        .replace(/^t$/i, "track")
        .replace(/^a$/i, "album")
        .replace(/^b$/i, "bundle");
}

export function extractReleaseWishlistActionContext(doc, tralbum = null) {
    if (!doc || typeof doc.querySelector !== "function") {
        return null;
    }

    const resolvedTralbum = tralbum || parseTralbumData(doc) || {};
    const collectInfo =
        parseJsonAttribute(
            doc.querySelector("[data-tralbum-collect-info]"),
            "data-tralbum-collect-info",
        ) || {};
    const pagedataBlob =
        parseJsonAttribute(doc.querySelector("#pagedata"), "data-blob") || {};
    const fanId = resolveFanIdFromPageState(pagedataBlob, collectInfo);
    if (!fanId) {
        return null;
    }

    const fanTralbumData = pagedataBlob.fan_tralbum_data || {};
    const isWishlisted =
        Boolean(fanTralbumData.is_wishlisted) ||
        Boolean(collectInfo.is_collected);
    const itemId =
        (resolvedTralbum.current && resolvedTralbum.current.id) ||
        collectInfo.collect_item_id ||
        "";
    const bandId =
        (resolvedTralbum.current && resolvedTralbum.current.band_id) ||
        collectInfo.collect_band_id ||
        "";
    const itemType = normalizeWishlistItemType(
        (resolvedTralbum.current && resolvedTralbum.current.type) ||
            collectInfo.collect_item_type ||
            "track",
    );
    const rawCrumbs =
        parseJsonAttribute(
            doc.querySelector("#js-crumbs-data"),
            "data-crumbs",
        ) || {};

    return {
        fanId,
        itemId: itemId ? String(itemId) : "",
        itemType,
        bandId: bandId ? String(bandId) : "",
        isWishlisted,
        canToggle: Boolean(fanId && itemId && bandId),
        crumbs: {
            collect_item_cb:
                typeof rawCrumbs.collect_item_cb === "string"
                    ? rawCrumbs.collect_item_cb
                    : "",
            uncollect_item_cb:
                typeof rawCrumbs.uncollect_item_cb === "string"
                    ? rawCrumbs.uncollect_item_cb
                    : "",
        },
    };
}

function extractReleaseWishlistState(doc, tralbum) {
    const context = extractReleaseWishlistActionContext(doc, tralbum);
    if (!context) {
        return null;
    }

    return {
        active: context.isWishlisted,
        canToggle: context.canToggle,
    };
}

export function parseReleasePage(htmlOrDoc, releaseUrl) {
    const documentFromHtml = htmlToDocument(htmlOrDoc);
    const tralbum = parseTralbumData(documentFromHtml);
    const jsonLd = shouldParseJsonLdFallback(tralbum)
        ? parseJsonLd(documentFromHtml)
        : null;
    const tracks = extractReleaseTracks(documentFromHtml, tralbum, jsonLd);
    const descriptionState = extractReleaseDescriptionState(
        documentFromHtml,
        tralbum,
        tracks,
    );
    const supporterState = extractReleaseSupporterState(
        documentFromHtml,
        tralbum,
    );
    const wishlistState = extractReleaseWishlistState(
        documentFromHtml,
        tralbum,
    );

    const parsed = {
        url: releaseUrl,
        // Recorded from the response itself: the page was rendered for
        // whichever account made this request, so it is the identity the
        // account fields below belong to.
        viewerKey: extractReleaseViewerKey(documentFromHtml),
        title: resolveReleaseTitle(documentFromHtml, tralbum, jsonLd),
        artist: resolveReleaseArtist(documentFromHtml, tralbum, jsonLd),
        releaseDate: resolveReleaseDate(documentFromHtml, tralbum, jsonLd),
        location: resolveReleaseLocation(documentFromHtml),
        artUrl: metaContent(documentFromHtml, 'meta[property="og:image"]'),
        digitalPrice: extractDigitalPrice(documentFromHtml),
        digitalOwnershipUrl: extractDigitalOwnershipUrl(documentFromHtml),
        isPreorder: extractReleaseIsPreorder(documentFromHtml, tralbum),
        hasBodyDescriptionSource: descriptionState.hasBodyDescriptionSource,
        description: descriptionState.description,
        descriptionHtml: descriptionState.descriptionHtml,
        tags: extractReleaseTags(documentFromHtml),
        tracks,
        supporterCount: supporterState.count,
        supporterCountIsExact: supporterState.isExact,
        supporterMoreAvailable: supporterState.moreAvailable,
        supporterNextToken: supporterState.nextToken,
        supporterItemId: supporterState.itemId,
        supporterItemType: supporterState.itemType,
    };
    if (wishlistState) {
        parsed.wishlistState = wishlistState;
    }
    return parsed;
}

function shouldParseJsonLdFallback(tralbum) {
    const hasTitle = Boolean(
        cleanText(
            firstString(
                tralbum && tralbum.current && tralbum.current.title,
                tralbum && tralbum.album_title,
            ),
        ),
    );
    const hasArtist = Boolean(cleanText(tralbum && tralbum.artist));
    const hasReleaseDate = Boolean(
        cleanText(
            firstString(
                tralbum && tralbum.album_release_date,
                tralbum &&
                    tralbum.current &&
                    tralbum.current.release_date,
            ),
        ),
    );
    const hasTracks = Boolean(
        tralbum &&
            Array.isArray(tralbum.trackinfo) &&
            tralbum.trackinfo.length,
    );

    return !(hasTitle && hasArtist && hasReleaseDate && hasTracks);
}

export function normalizeReleaseData(data, options = {}) {
    if (!data || typeof data !== "object") {
        return createEmptyReleaseData();
    }

    const tracks = normalizeTracks(data.tracks);
    const hasBodyDescriptionSource =
        data.hasBodyDescriptionSource !== false;
    const descriptionState = normalizeDescriptionState({
        descriptionText: data.description || "",
        descriptionHtml: data.descriptionHtml || "",
        tracks,
        hasBodyDescriptionSource,
        alreadySanitized: options.descriptionSanitized === true,
    });

    const normalized = {
        ...createEmptyReleaseData(),
        ...data,
        hasBodyDescriptionSource,
        description: descriptionState.description,
        descriptionHtml: descriptionState.descriptionHtml,
        digitalPrice: cleanText(data.digitalPrice || ""),
        digitalOwnershipUrl: cleanText(data.digitalOwnershipUrl || ""),
        digitalDownloadUrl: cleanText(data.digitalDownloadUrl || ""),
        isPreorder: data.isPreorder === true,
        supporterCount: normalizeNonNegativeInteger(data.supporterCount),
        supporterCountIsExact: data.supporterCountIsExact === true,
        supporterCountLabel: cleanText(data.supporterCountLabel || ""),
        supporterCountAuthoritative:
            data.supporterCountAuthoritative === true,
        supporterMoreAvailable: data.supporterMoreAvailable === true,
        supporterNextToken: cleanText(data.supporterNextToken || ""),
        supporterItemId: normalizeNonNegativeInteger(data.supporterItemId),
        supporterItemType: normalizeSupporterItemType(data.supporterItemType),
        tags: Array.isArray(data.tags)
            ? data.tags.map((tag) => cleanText(tag)).filter(Boolean)
            : [],
        tracks,
    };
    if (data.wishlistState && typeof data.wishlistState === "object") {
        normalized.wishlistState = {
            active: Boolean(data.wishlistState.active),
            canToggle: Boolean(data.wishlistState.canToggle),
        };
    } else if (Object.prototype.hasOwnProperty.call(normalized, "wishlistState")) {
        delete normalized.wishlistState;
    }
    return normalized;
}

export function createEmptyReleaseData() {
    return {
        url: "",
        title: "",
        artist: "",
        releaseDate: "",
        location: "",
        digitalPrice: "",
        digitalOwnershipUrl: "",
        digitalDownloadUrl: "",
        isPreorder: false,
        description: "",
        descriptionHtml: "",
        tags: [],
        tracks: [],
        supporterCount: 0,
        supporterCountIsExact: false,
        supporterCountLabel: "",
        supporterCountAuthoritative: false,
        supporterMoreAvailable: false,
        supporterNextToken: "",
        supporterItemId: 0,
        supporterItemType: "",
    };
}

function extractReleaseIsPreorder(doc, tralbum) {
    if (
        tralbum &&
        tralbum.current &&
        tralbum.current.is_preorder === true
    ) {
        return true;
    }

    return Array.from(
        doc.querySelectorAll(
            ".buyItem.digital h4, .buyItem.digital .download-link, .buyItem.digital .buy-link",
        ),
    ).some((node) => /\bpre-order\b/i.test(cleanText(node.textContent || "")));
}

function extractReleaseSupporterState(doc, tralbum) {
    const collectors = parseReleaseCollectorsData(doc);
    const tralbumIdentity = getTralbumSupporterIdentity(tralbum);
    if (!collectors) {
        const domCount = countDomSupporterThumbs(doc);
        return {
            count: domCount,
            isExact: domCount > 0,
            moreAvailable: false,
            nextToken: "",
            itemId: tralbumIdentity.itemId,
            itemType: tralbumIdentity.itemType,
        };
    }

    const thumbs = Array.isArray(collectors.thumbs)
        ? collectors.thumbs
        : [];
    const reviews = Array.isArray(collectors.reviews)
        ? collectors.reviews
        : [];
    const shownReviews = Array.isArray(collectors.shown_reviews)
        ? collectors.shown_reviews
        : [];
    const supporterCount = countUniqueSupporters([
        ...thumbs,
        ...reviews,
        ...shownReviews,
    ]);
    const fallbackCount = supporterCount || countDomSupporterThumbs(doc);
    const moreAvailable = Boolean(collectors.more_thumbs_available);
    const lastThumb = thumbs[thumbs.length - 1] || null;

    return {
        count: fallbackCount,
        isExact: fallbackCount > 0 && !moreAvailable,
        moreAvailable,
        nextToken: cleanText(lastThumb && lastThumb.token),
        itemId: tralbumIdentity.itemId,
        itemType: tralbumIdentity.itemType,
    };
}

function parseReleaseCollectorsData(doc) {
    const node = doc.querySelector(
        "#collectors-data[data-blob], [data-blob*='more_thumbs_available']",
    );
    if (!node) {
        return null;
    }

    const parsed = parseJsonAttribute(node, "data-blob");
    return parsed && typeof parsed === "object" ? parsed : null;
}

export function countUniqueSupporters(values) {
    const seen = new Set();
    values.forEach((value) => {
        const key = getSupporterUniqueKey(value);
        if (key) {
            seen.add(key);
        }
    });
    return seen.size;
}

export function getSupporterUniqueKey(value) {
    if (!value || typeof value !== "object") {
        return "";
    }

    const fanId = normalizeNonNegativeInteger(value.fan_id || value.fanId);
    if (fanId) {
        return `fan:${fanId}`;
    }

    const username = cleanText(value.username || value.url || "");
    return username ? `user:${username.toLowerCase()}` : "";
}

function countDomSupporterThumbs(doc) {
    const deets = doc.querySelector(".deets.populated");
    if (!deets) {
        return 0;
    }

    const thumbNodes = deets.querySelectorAll(".thumb");
    if (thumbNodes.length) {
        return thumbNodes.length;
    }

    return deets.querySelectorAll("a[href*='bandcamp.com/'] img, img")
        .length;
}

function getTralbumSupporterIdentity(tralbum) {
    const current = tralbum && tralbum.current ? tralbum.current : null;
    const itemId = normalizeNonNegativeInteger(
        current && current.id ? current.id : tralbum && tralbum.id,
    );
    const itemType = normalizeSupporterItemType(
        (current && current.type) ||
            (tralbum && tralbum.item_type) ||
            (tralbum && tralbum.type) ||
            "",
    );

    return {
        itemId,
        itemType,
    };
}

export function normalizeSupporterItemType(value) {
    const type = cleanText(value || "").toLowerCase();
    if (type === "a" || type === "album") {
        return "a";
    }
    if (type === "t" || type === "track") {
        return "t";
    }
    return "";
}

export function normalizeNonNegativeInteger(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) {
        return 0;
    }
    return Math.floor(number);
}

export function resolveReleaseTitle(doc, tralbum, jsonLd) {
    return (
        firstString(tralbum && tralbum.current && tralbum.current.title) ||
        firstString(tralbum && tralbum.album_title) ||
        firstString(jsonLd && jsonLd.name) ||
        metaContent(doc, 'meta[property="og:title"]') ||
        textContent(doc, ".trackTitle") ||
        textContent(doc, "h1") ||
        cleanTitle(doc.title)
    );
}

function resolveReleaseArtist(doc, tralbum, jsonLd) {
    return (
        firstString(tralbum && tralbum.artist) ||
        extractJsonArtist(jsonLd) ||
        textContent(doc, "#name-section .artist") ||
        textContent(doc, "#band-name-location .title") ||
        metaContent(doc, 'meta[property="og:site_name"]') ||
        ""
    );
}

function extractReleaseTracks(doc, tralbum, jsonLd) {
    const tralbumTracks = uniqueTracks(extractTralbumTracks(tralbum));
    if (tralbumTracks.length) {
        return tralbumTracks.slice(0, CONFIG.maxTracks);
    }

    const jsonTracks = extractJsonTracks(jsonLd);
    const domTracks = extractDomTracks(doc);

    return uniqueTracks([...jsonTracks, ...domTracks]).slice(
        0,
        CONFIG.maxTracks,
    );
}

function extractReleaseDescriptionState(doc, tralbum, tracks) {
    const tralbumAbout = cleanText(
        firstString(tralbum && tralbum.current && tralbum.current.about),
    );
    const tralbumAboutText = textContent(doc, ".tralbum-about");
    const albumAboutText = textContent(doc, ".album-about");
    const itempropDescriptionText = textContent(
        doc,
        "[itemprop='description']:not(meta)",
    );
    const rawDescriptionHtml = extractDescriptionHtml(doc);
    const descriptionText =
        tralbumAbout ||
        tralbumAboutText ||
        albumAboutText ||
        itempropDescriptionText ||
        "";
    const hasBodyDescriptionSource = Boolean(
        tralbumAbout ||
        tralbumAboutText ||
        albumAboutText ||
        itempropDescriptionText ||
        rawDescriptionHtml,
    );
    const descriptionState = normalizeDescriptionState({
        descriptionText,
        descriptionHtml: rawDescriptionHtml,
        tracks,
        hasBodyDescriptionSource,
        alreadySanitized: true,
    });

    return {
        hasBodyDescriptionSource,
        description: descriptionState.description,
        descriptionHtml: descriptionState.descriptionHtml,
    };
}

function extractReleaseTags(doc) {
    return uniqueStrings([
        ...queryTexts(doc, ".tralbum-tags a"),
        ...queryTexts(doc, "a.tag"),
        ...queryTexts(doc, 'a[href*="/tag/"]'),
    ]).filter((tag) => !/^tags?$/i.test(tag));
}

function resolveReleaseDate(doc, tralbum, jsonLd) {
    return (
        firstString(tralbum && tralbum.album_release_date) ||
        firstString(
            tralbum && tralbum.current && tralbum.current.release_date,
        ) ||
        firstString(jsonLd && jsonLd.datePublished) ||
        attrContent(doc, "time[datetime]", "datetime") ||
        metaContent(doc, 'meta[itemprop="datePublished"]') ||
        findReleasedDate(doc)
    );
}

function resolveReleaseLocation(doc) {
    return (
        textContent(doc, "#band-name-location .location") ||
        textContent(doc, ".location") ||
        ""
    );
}

function extractDigitalPrice(doc) {
    return extractDigitalPriceFromBuyItem(doc) || "";
}

function extractDigitalOwnershipUrl(doc) {
    const directLink = doc.querySelector("a.you-own-this-link[href]");
    if (directLink && isBandcampFanProfileUrl(directLink.href)) {
        return directLink.href;
    }

    const ownedBlock = doc.querySelector(
        ".you-own-this.digital, .you-own-this",
    );
    if (!ownedBlock) {
        return "";
    }

    const link = Array.from(ownedBlock.querySelectorAll("a[href]")).find(
        (candidate) => isBandcampFanProfileUrl(candidate.href),
    );
    return link ? link.href : "";
}

function extractDigitalPriceFromBuyItem(doc) {
    const buyItem = doc.querySelector(
        ".buyItem.digital, .you-own-this.digital, a.you-own-this-link",
    );
    if (!buyItem) {
        return "";
    }

    const explicitLabel = extractExplicitDigitalPriceLabel(
        normalizedText(buyItem),
    );
    if (explicitLabel) {
        return explicitLabel;
    }

    const basePrice = cleanText(
        buyItem.querySelector(".base-text-color")?.textContent || "",
    );
    if (!basePrice) {
        return "";
    }

    const extras = Array.from(buyItem.querySelectorAll(".buyItemExtra"))
        .map((node) => cleanText(node.textContent || ""))
        .filter(Boolean);
    return normalizeDigitalPriceText([basePrice, ...extras].join(" "));
}

function extractExplicitDigitalPriceLabel(value) {
    const text = cleanText(value || "");
    if (/you own this/i.test(text)) {
        return "you own this";
    }
    if (/free download/i.test(text)) {
        return "free download";
    }
    if (/name your price/i.test(text)) {
        return "name your price";
    }

    return "";
}

function normalizeDigitalPriceText(value) {
    const explicitLabel = extractExplicitDigitalPriceLabel(value);
    if (explicitLabel) {
        return explicitLabel;
    }

    const text = cleanText(value || "")
        .replace(/\b(?:Buy|Pre-order) Digital (?:Album|Track)\b/gi, "")
        .replace(/\bDigital (?:Album|Track)\b/gi, "")
        .replace(/\bStreaming \+ Download\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!text || /^free download$/i.test(text)) {
        return text;
    }

    return text;
}

function normalizeDescriptionState({
    descriptionText,
    descriptionHtml,
    tracks,
    hasBodyDescriptionSource,
    alreadySanitized = false,
}) {
    const cleanDescription = cleanText(descriptionText || "");
    const truncatedDescription = truncate(
        cleanDescription,
        CONFIG.maxDescriptionLength,
    );
    const cleanedHtml = alreadySanitized
        ? String(descriptionHtml || "").trim()
        : sanitizeDescriptionHtml(descriptionHtml || "");
    const normalizedHtml =
        cleanedHtml ||
        plainTextToDescriptionHtml(
            truncatedDescription,
            CONFIG.maxDescriptionLength,
        );
    const shouldSuppress =
        !hasBodyDescriptionSource ||
        isLikelyTracklistText(cleanDescription, tracks) ||
        (!cleanDescription && isLikelyTracklistHtml(normalizedHtml, tracks));

    return {
        description: shouldSuppress ? "" : truncatedDescription,
        descriptionHtml: shouldSuppress ? "" : normalizedHtml,
    };
}

function normalizeTracks(tracks) {
    if (!Array.isArray(tracks)) {
        return [];
    }

    return tracks
        .map((track) => {
            if (!track) {
                return null;
            }

            if (typeof track === "string") {
                return createTrackData(track, "", "", "");
            }

            return createTrackData(
                track.title,
                track.trackId || track.track_id || "",
                track.streamUrl || "",
                track.duration || "",
                track.titleLink || track.title_link || "",
            );
        })
        .filter(Boolean);
}

export function needsTrackRefresh(data) {
    if (!data || !Array.isArray(data.tracks) || !data.tracks.length) {
        return false;
    }

    return (
        data.tracks.some((track) => track && track.title) &&
        !data.tracks.some((track) => track && track.streamUrl)
    );
}

export function needsDescriptionFormatRefresh(normalizedData) {
    if (!normalizedData || typeof normalizedData !== "object") {
        return false;
    }
    if (
        (normalizedData.description && !normalizedData.descriptionHtml) ||
        (normalizedData.descriptionHtml &&
            !/<(?:p|br|a)\b/i.test(normalizedData.descriptionHtml) &&
            /\n|https?:\/\//i.test(normalizedData.description))
    ) {
        return true;
    }

    return isLikelyTracklistDescription(normalizedData);
}

function parseJsonLd(doc) {
    const documents = readJsonLdDocuments(doc);
    for (const item of documents) {
        const release = findJsonLdReleaseCandidate(item);
        if (release) {
            return release;
        }
    }

    return null;
}

function readJsonLdDocuments(doc) {
    return Array.from(
        doc.querySelectorAll('script[type="application/ld+json"]'),
    )
        .map((script) => {
            try {
                return JSON.parse(script.textContent.trim());
            } catch (_error) {
                return null;
            }
        })
        .filter(Boolean);
}

function findJsonLdReleaseCandidate(documentValue) {
    const candidates = Array.isArray(documentValue)
        ? documentValue
        : [documentValue];

    return (
        candidates.find((item) => {
            const type = Array.isArray(item["@type"])
                ? item["@type"]
                : [item["@type"]];
            return type.some((value) =>
                /MusicAlbum|MusicRecording|Album|Track/i.test(
                    String(value),
                ),
            );
        }) || null
    );
}

export function parseTralbumData(doc) {
    const dataAttrResult = parseTralbumDataAttribute(doc);
    if (dataAttrResult) {
        return dataAttrResult;
    }

    return parseLegacyTralbumScriptFallback(doc);
}

function parseTralbumDataAttribute(doc) {
    const dataNode = doc.querySelector("[data-tralbum]");
    if (!dataNode) {
        return null;
    }

    try {
        return JSON.parse(dataNode.getAttribute("data-tralbum"));
    } catch (_error) {
        return null;
    }
}

function parseLegacyTralbumScriptFallback(doc) {
    const scripts = Array.from(doc.scripts);
    const tralbumScript = scripts.find((script) =>
        /TralbumData|trackinfo/.test(script.textContent),
    );
    if (!tralbumScript) {
        return null;
    }

    const text = tralbumScript.textContent;
    const titleMatch = text.match(/(?:album_title|title):\s*"([^"]+)"/);
    const artistMatch = text.match(/artist:\s*"([^"]+)"/);
    const dateMatch = text.match(/album_release_date:\s*"([^"]+)"/);
    const trackMatches = Array.from(
        text.matchAll(/"title"\s*:\s*"([^"]+)"/g),
    );

    return {
        album_title: titleMatch ? decodeJsString(titleMatch[1]) : "",
        artist: artistMatch ? decodeJsString(artistMatch[1]) : "",
        album_release_date: dateMatch ? decodeJsString(dateMatch[1]) : "",
        trackinfo: trackMatches.map((match) => ({
            title: decodeJsString(match[1]),
        })),
    };
}

function extractJsonArtist(jsonLd) {
    return getJsonLdEntityNames(jsonLd && jsonLd.byArtist);
}

function extractJsonTracks(jsonLd) {
    return getJsonLdArrayValue(jsonLd && jsonLd.track)
        .map((track) => {
            if (typeof track === "string") {
                return createTrackData(track, "", "", "");
            }

            return createTrackData(
                track && track.name,
                "",
                "",
                track && track.duration ? track.duration : "",
            );
        })
        .filter(Boolean);
}

function getJsonLdEntityNames(value) {
    if (!value) {
        return "";
    }

    if (typeof value === "string") {
        return cleanText(value);
    }

    return getJsonLdArrayValue(value)
        .map((item) => cleanText(item && item.name))
        .filter(Boolean)
        .join(", ");
}

function getJsonLdArrayValue(value) {
    if (!value) {
        return [];
    }

    return Array.isArray(value) ? value : [value];
}

function extractDomTracks(doc) {
    const trackTitles = queryTexts(doc, "#track_table .track-title");
    const fallbackTitles = trackTitles.length
        ? trackTitles
        : queryTexts(doc, ".track-title");

    return fallbackTitles.map((title) =>
        createTrackData(title, "", "", ""),
    );
}

function extractTralbumTracks(tralbum) {
    if (!tralbum || !Array.isArray(tralbum.trackinfo)) {
        return [];
    }

    return tralbum.trackinfo
        .map((track) =>
            createTrackData(
                track && track.title,
                track && (track.track_id || track.id || ""),
                track && track.file && track.file["mp3-128"]
                    ? track.file["mp3-128"]
                    : "",
                track && typeof track.duration !== "undefined"
                    ? track.duration
                    : "",
                track && track.title_link ? track.title_link : "",
            ),
        )
        .filter(Boolean);
}

export function createTrackData(title, trackId, streamUrl, duration, titleLink) {
    const cleanTitleValue = cleanText(title);
    if (!cleanTitleValue) {
        return null;
    }

    return {
        title: cleanTitleValue,
        trackId: cleanText(trackId),
        streamUrl: cleanText(streamUrl),
        duration: normalizeTrackDuration(duration),
        titleLink: cleanText(titleLink),
    };
}

function normalizeTrackDuration(value) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        return formatTrackDuration(value);
    }

    const text = cleanText(value);
    if (!text) {
        return "";
    }

    if (/^\d+:\d{2}(?::\d{2})?$/.test(text)) {
        return text;
    }

    const isoMatch = text.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (isoMatch) {
        const hours = Number(isoMatch[1] || 0);
        const minutes = Number(isoMatch[2] || 0);
        const seconds = Number(isoMatch[3] || 0);
        return formatTrackDuration(hours * 3600 + minutes * 60 + seconds);
    }

    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) {
        return formatTrackDuration(numeric);
    }

    return "";
}

function formatTrackDuration(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
        return "";
    }

    const whole = Math.round(totalSeconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const seconds = whole % 60;
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }

    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function uniqueTracks(values) {
    const seenExact = new Set();
    const seenRichTitles = new Set();
    const seenPlainTitles = new Set();
    const result = [];

    values.forEach((track) => {
        if (!track || !track.title) {
            return;
        }

        const exactKey = getTrackUniquenessKey(track);
        const titleKey = `title:${track.title.toLowerCase()}`;
        const hasRichIdentity = !exactKey.startsWith("title:");

        if (hasRichIdentity) {
            if (seenExact.has(exactKey)) {
                return;
            }
            seenExact.add(exactKey);
            seenRichTitles.add(titleKey);
            result.push(track);
            return;
        }

        if (seenRichTitles.has(titleKey) || seenPlainTitles.has(titleKey)) {
            return;
        }

        seenPlainTitles.add(titleKey);
        result.push(track);
    });

    return result;
}

function getTrackUniquenessKey(track) {
    const trackId = cleanText(track && track.trackId);
    if (trackId) {
        return `id:${trackId}`;
    }

    const titleLink = cleanText(track && track.titleLink);
    if (titleLink) {
        return `link:${titleLink.toLowerCase()}`;
    }

    const streamUrl = cleanText(track && track.streamUrl);
    if (streamUrl) {
        return `stream:${streamUrl.toLowerCase()}`;
    }

    return `title:${track.title.toLowerCase()}`;
}

function findReleasedDate(doc) {
    const candidates = queryTexts(
        doc,
        ".tralbumData, .tralbum-credits, .credits, #trackInfo",
    );
    for (const candidate of candidates) {
        const match = candidate.match(/released\s+([^\n.]+)/i);
        if (match && match[1]) {
            return match[1].trim();
        }
    }

    return "";
}
