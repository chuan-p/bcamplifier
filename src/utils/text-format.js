export function metaContent(doc, selector) {
    return attrContent(doc, selector, "content");
}

const DESCRIPTION_ALLOWED_TAGS = new Set([
    "A",
    "BR",
    "P",
    "EM",
    "STRONG",
    "B",
    "I",
]);

let cachedDomParserCtor = null;
let cachedDomParser = null;

export function parseHtmlDocument(html) {
    const ParserCtor = typeof DOMParser === "function" ? DOMParser : null;
    if (!ParserCtor) {
        return null;
    }
    if (!cachedDomParser || cachedDomParserCtor !== ParserCtor) {
        cachedDomParserCtor = ParserCtor;
        cachedDomParser = new ParserCtor();
    }
    return cachedDomParser.parseFromString(html || "", "text/html");
}

function buildSanitizedFragmentFromNode(root, targetDoc) {
    if (!root || !targetDoc) {
        return null;
    }

    const sanitizeNode = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            return targetDoc.createTextNode(node.textContent || "");
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const tagName = node.tagName.toUpperCase();
        if (!DESCRIPTION_ALLOWED_TAGS.has(tagName)) {
            const fragment = targetDoc.createDocumentFragment();
            Array.from(node.childNodes).forEach((child) => {
                const sanitizedChild = sanitizeNode(child);
                if (sanitizedChild) {
                    fragment.appendChild(sanitizedChild);
                }
            });
            return fragment;
        }

        const cleanNode = targetDoc.createElement(tagName.toLowerCase());
        if (tagName === "A") {
            const href = node.getAttribute("href") || "";
            if (/^https?:\/\//i.test(href)) {
                cleanNode.setAttribute("href", href);
                cleanNode.setAttribute("target", "_blank");
                cleanNode.setAttribute("rel", "noopener noreferrer");
            }
        }

        Array.from(node.childNodes).forEach((child) => {
            const sanitizedChild = sanitizeNode(child);
            if (sanitizedChild) {
                cleanNode.appendChild(sanitizedChild);
            }
        });

        return cleanNode;
    };

    const fragment = targetDoc.createDocumentFragment();
    Array.from(root.childNodes).forEach((child) => {
        const sanitizedChild = sanitizeNode(child);
        if (sanitizedChild) {
            fragment.appendChild(sanitizedChild);
        }
    });
    return fragment;
}

export function extractDescriptionHtml(doc) {
    const descriptionNode = doc.querySelector(
        ".tralbum-about, .album-about",
    );
    if (!descriptionNode) {
        return "";
    }

    const fragment = buildSanitizedFragmentFromNode(descriptionNode, doc);
    if (!fragment || !fragment.childNodes.length) {
        return "";
    }

    const wrapper = doc.createElement("div");
    wrapper.appendChild(fragment);
    return wrapper.innerHTML.trim();
}

export function buildSanitizedDescriptionFragment(rawHtml, targetDoc) {
    if (!rawHtml || !targetDoc) {
        return null;
    }

    const parsed = parseHtmlDocument(`<div>${rawHtml}</div>`);
    const root = parsed && parsed.body && parsed.body.firstElementChild;
    if (!root) {
        return null;
    }

    const fragment = buildSanitizedFragmentFromNode(root, targetDoc);
    if (!fragment || !fragment.childNodes.length) {
        return null;
    }

    return fragment;
}

export function sanitizeDescriptionHtml(rawHtml) {
    if (!rawHtml) {
        return "";
    }

    const parsed = parseHtmlDocument(`<div>${rawHtml}</div>`);
    const root = parsed && parsed.body && parsed.body.firstElementChild;
    if (!root) {
        return "";
    }

    const fragment = buildSanitizedFragmentFromNode(root, parsed);
    if (!fragment) {
        return "";
    }

    const wrapper = parsed.createElement("div");
    wrapper.appendChild(fragment);
    return wrapper.innerHTML.trim();
}

export function plainTextToDescriptionHtml(value, maxLength) {
    const raw = String(value || "")
        .replace(/\r\n/g, "\n")
        .trim();
    if (!raw) {
        return "";
    }

    const shortened =
        raw.length > maxLength
            ? `${raw.slice(0, maxLength - 3).trim()}...`
            : raw;
    const escaped = escapeHtml(shortened);
    const linked = escaped.replace(
        /(https?:\/\/[^\s<]+)/gi,
        '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>',
    );
    return linked
        .split(/\n{2,}/)
        .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
        .join("");
}

export function descriptionHtmlToText(value) {
    const html = String(value || "").trim();
    if (!html) {
        return "";
    }

    const parsed = parseHtmlDocument(`<div>${html}</div>`);
    return cleanText((parsed && parsed.body && parsed.body.textContent) || "");
}

export function isLikelyTracklistHtml(value, tracks) {
    return isLikelyTracklistText(descriptionHtmlToText(value), tracks);
}

export function isLikelyTracklistDescription(data) {
    if (!data) {
        return false;
    }

    return (
        isLikelyTracklistText(data.description || "", data.tracks) ||
        isLikelyTracklistHtml(data.descriptionHtml || "", data.tracks)
    );
}

export function isLikelyTracklistText(value, tracks) {
    const text = String(value || "").trim();
    if (!text || !Array.isArray(tracks) || tracks.length < 1) {
        return false;
    }

    const normalized = cleanText(text).toLowerCase();
    const numberedItems = (text.match(/\b\d+\.\s+/g) || []).length;
    const matchingTrackTitles = tracks.filter((track) => {
        const title = cleanText(
            track && track.title ? track.title : "",
        ).toLowerCase();
        return title && normalized.includes(title);
    }).length;

    const hasReleaseSummaryShape =
        /\bby\b.+\breleased\b/i.test(text) ||
        /\breleased\s+\d{1,2}\s+\w+\s+\d{4}\b/i.test(text);
    const isSingleTrackAutoSummary =
        tracks.length === 1 &&
        hasReleaseSummaryShape &&
        matchingTrackTitles >= 1 &&
        numberedItems >= 1;

    if (isSingleTrackAutoSummary) {
        return true;
    }

    if (
        matchingTrackTitles >= Math.min(4, tracks.length) &&
        numberedItems >= 2
    ) {
        return true;
    }

    if (
        hasReleaseSummaryShape &&
        matchingTrackTitles >= Math.min(2, tracks.length) &&
        numberedItems >= 1
    ) {
        return true;
    }

    return false;
}

export function attrContent(doc, selector, attrName) {
    const node = doc.querySelector(selector);
    return node ? cleanText(node.getAttribute(attrName) || "") : "";
}

export function textContent(doc, selector) {
    const node = doc.querySelector(selector);
    return node ? normalizedText(node) : "";
}

export function queryTexts(doc, selector) {
    return Array.from(doc.querySelectorAll(selector))
        .map((node) => normalizedText(node))
        .filter(Boolean);
}

export function normalizedText(node) {
    return cleanText(node.textContent || "");
}

export function cleanText(value) {
    return String(value || "")
        .replace(/\u00a0/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function escapeHtml(value) {
    return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function cleanTitle(value) {
    return cleanText(
        String(value || "").replace(/\s*\|\s*Bandcamp\s*$/i, ""),
    );
}

export function firstString(...values) {
    for (const value of values) {
        if (typeof value === "string" && value.trim()) {
            return cleanText(value);
        }
    }
    return "";
}

export function uniqueStrings(values) {
    const seen = new Set();
    const result = [];

    values.forEach((value) => {
        const cleaned = cleanText(value);
        const key = cleaned.toLowerCase();
        if (!cleaned || seen.has(key)) {
            return;
        }

        seen.add(key);
        result.push(cleaned);
    });

    return result;
}

export function truncate(value, maxLength) {
    const text = cleanText(value);
    if (!text || text.length <= maxLength) {
        return text;
    }

    return `${text.slice(0, maxLength - 3).trim()}...`;
}

export function compactJoin(values, separator) {
    return values.map(cleanText).filter(Boolean).join(separator);
}

export function formatReleaseDate(value) {
    if (!value) {
        return "";
    }

    const text = cleanText(value);
    if (!text) {
        return "";
    }

    // Bandcamp reports release dates as date-only values (YYYY-MM-DD). Those
    // parse as UTC midnight, so rendering them in local time shows the
    // previous day for everybody west of UTC. Build a local date instead.
    //
    // Only bare date-only values take this path: a full timestamp carries
    // its own time and offset, and rewriting it as local midnight would
    // shift the calendar day in the other direction.
    const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) {
        const year = Number(dateOnly[1]);
        const month = Number(dateOnly[2]);
        const day = Number(dateOnly[3]);
        const localDate = new Date(year, month - 1, day);
        // Reject impossible dates (2026-13-45, 2026-02-30): Date rolls
        // those over instead of failing, so compare every field back.
        if (
            month >= 1 &&
            month <= 12 &&
            day >= 1 &&
            day <= 31 &&
            localDate.getFullYear() === year &&
            localDate.getMonth() === month - 1 &&
            localDate.getDate() === day
        ) {
            return localDate.toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
            });
        }

        // The value claimed to be a date-only string but cannot be one.
        // Do not fall through to Date, which silently rolls 2026-02-30
        // over to March 1.
        return text;
    }

    const date = new Date(text);
    if (Number.isNaN(date.getTime())) {
        return text;
    }

    return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
    });
}

export function buildSummaryText(data) {
    const parts = [];
    if (data && data.description) {
        parts.push("Description");
    }
    if (data && Array.isArray(data.tracks) && data.tracks.length) {
        parts.push(`${data.tracks.length} tracks`);
    }
    if (data && Array.isArray(data.tags) && data.tags.length) {
        parts.push(`${data.tags.length} tags`);
    }
    return parts.length ? parts.join(" · ") : "Extra context loaded";
}

export function buildLoadedSummaryText(data, result) {
    const summary = buildSummaryText(data);
    if (!(result && result.fromCache)) {
        return summary;
    }

    if (result.stale) {
        return summary === "Extra context loaded"
            ? "Extra context loaded from cached fallback"
            : `${summary} · cached fallback`;
    }

    return summary === "Extra context loaded"
        ? "Extra context loaded from cache"
        : `${summary} · cached`;
}

export function hasExpandableContent(data) {
    return Boolean(data && data.tracks && data.tracks.length);
}

export function hasVisibleEnhancements(data) {
    if (!data || typeof data !== "object") {
        return false;
    }

    return Boolean(
        formatReleaseDate(data.releaseDate) ||
        data.location ||
        data.description ||
        (data.tags && data.tags.length) ||
        (data.tracks && data.tracks.length),
    );
}

export function decodeJsString(value) {
    try {
        return JSON.parse(`"${value}"`);
    } catch (_error) {
        return cleanText(value);
    }
}
