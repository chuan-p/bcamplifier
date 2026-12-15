const DEFAULT_VIEWPORT_GAP = 16;
const TRACK_ROW_SCROLL_MARGIN = 24;
const DEFAULT_AUTO_FOLLOW_CHAIN_WINDOW_MS = 1200;

export function createAutoFollowTracker(
    chainWindowMs = DEFAULT_AUTO_FOLLOW_CHAIN_WINDOW_MS,
) {
    let card = null;
    let until = 0;
    let startY = 0;
    let targetY = null;

    return {
        record(nextCard, nextStartY, nextTargetY, now = Date.now()) {
            card = nextCard && typeof nextCard === "object" ? nextCard : null;
            until = now + chainWindowMs;
            startY = Number(nextStartY) || 0;
            targetY = nextTargetY === null ? null : Number(nextTargetY) || 0;
        },
        isChained(candidateCard, currentScrollY, now = Date.now()) {
            if (
                !candidateCard ||
                card !== candidateCard ||
                now > until
            ) {
                return false;
            }

            if (targetY === null) {
                return true;
            }

            const y = Number(currentScrollY) || 0;
            const minExpected = Math.min(startY, targetY) - 48;
            const maxExpected = Math.max(startY, targetY) + 48;
            return y >= minExpected && y <= maxExpected;
        },
    };
}
const KNOWN_TOP_CHROME_SELECTORS = [
    "#grid-tabs-sticky",
    "#menubar-wrapper",
    "#menubar-vm",
    "#menubar",
    "#hd",
    ".menubar-outer",
    ".menubar-2018",
    ".sticky-header",
    "[role='banner']",
];

export function computeSafeViewportBounds({
    viewportHeight,
    topChromeBottom = 0,
    bottomChromeTop = viewportHeight,
    gap = DEFAULT_VIEWPORT_GAP,
}) {
    const vh = Math.max(0, Number(viewportHeight) || 0);
    const topObstruction = Math.max(0, Math.min(vh, Number(topChromeBottom) || 0));
    const bottomObstruction = Math.max(
        topObstruction,
        Math.min(vh, Number(bottomChromeTop) || vh),
    );
    const available = bottomObstruction - topObstruction;
    const effectiveGap =
        available > gap * 2 + 40
            ? gap
            : Math.max(0, Math.floor(Math.min(gap, available * 0.08)));
    const safeTop = Math.ceil(topObstruction + effectiveGap);
    const safeBottom = Math.max(
        safeTop + 1,
        Math.floor(bottomObstruction - effectiveGap),
    );

    return {
        viewportHeight: vh,
        topChromeBottom: topObstruction,
        bottomChromeTop: bottomObstruction,
        safeTop,
        safeBottom,
        safeHeight: Math.max(1, safeBottom - safeTop),
    };
}

export function isRectVisibleInSafeViewport(rect, safeViewport) {
    if (!rect || !safeViewport) {
        return false;
    }

    const height = Number(rect.height);
    if (!Number.isFinite(height) || height <= 0) {
        return false;
    }

    const overlap =
        Math.min(Number(rect.bottom), safeViewport.safeBottom) -
        Math.max(Number(rect.top), safeViewport.safeTop);
    const minOverlap = Math.min(40, height * 0.5);
    return overlap >= minOverlap;
}

export function isRectFullyInSafeViewport(rect, safeViewport, tolerance = 2) {
    if (!rect || !safeViewport) {
        return false;
    }

    const height = Number(rect.height);
    if (!Number.isFinite(height) || height <= 0) {
        return false;
    }

    return (
        Number(rect.top) >= safeViewport.safeTop - tolerance &&
        Number(rect.bottom) <= safeViewport.safeBottom + tolerance
    );
}

export function doesCardNeedScroll({
    cardRect,
    trackRect = null,
    safeViewport,
    tolerance = 2,
}) {
    if (!cardRect || !safeViewport || cardRect.height <= 0) {
        return false;
    }

    if (cardRect.height <= safeViewport.safeHeight) {
        return !isRectFullyInSafeViewport(cardRect, safeViewport, tolerance);
    }

    // For cards taller than the safe viewport, scrolling is needed if the card
    // header is above/below the comfortable top band or the active track row
    // itself is clipped by the top bar or bottom player.
    const topClipped =
        cardRect.top < safeViewport.safeTop - tolerance ||
        cardRect.top > safeViewport.safeBottom - 40;
    const trackClipped = Boolean(
        trackRect &&
            trackRect.height > 0 &&
            !isRectFullyInSafeViewport(trackRect, safeViewport, tolerance),
    );
    return topClipped || trackClipped;
}

export function computeCardScrollTargetY({
    cardRect,
    trackRect = null,
    scrollY = 0,
    safeViewport,
    maxScrollY = Number.POSITIVE_INFINITY,
}) {
    if (!cardRect || !safeViewport || cardRect.height <= 0) {
        return null;
    }

    const currentScrollY = Number(scrollY) || 0;
    const cardDocTop = currentScrollY + Number(cardRect.top);
    const cardDocBottom = currentScrollY + Number(cardRect.bottom);
    const cardHeight = Number(cardRect.height);
    const { safeTop, safeBottom, safeHeight } = safeViewport;
    const safeCenter = (safeTop + safeBottom) / 2;

    let targetY;
    if (cardHeight <= safeHeight) {
        const cardCenter = (cardDocTop + cardDocBottom) / 2;
        targetY = cardCenter - safeCenter;
    } else {
        const minScroll = cardDocTop - safeTop;
        const maxCardScroll = Math.max(minScroll, cardDocBottom - safeBottom);
        targetY = minScroll;

        if (trackRect && trackRect.height > 0) {
            const trackDocTop = currentScrollY + Number(trackRect.top);
            const trackDocBottom = currentScrollY + Number(trackRect.bottom);
            const projectedTrackTop = trackDocTop - targetY;
            const projectedTrackBottom = trackDocBottom - targetY;
            if (
                projectedTrackBottom > safeBottom ||
                projectedTrackTop < safeTop
            ) {
                const trackDocCenter = (trackDocTop + trackDocBottom) / 2;
                targetY = Math.min(
                    maxCardScroll,
                    Math.max(minScroll, trackDocCenter - safeCenter),
                );
            }
        }
    }

    return clampScrollY(targetY, maxScrollY);
}

export function computeTrackRowScrollTargetY({
    cardRect = null,
    trackRect,
    scrollY = 0,
    safeViewport,
    maxScrollY = Number.POSITIVE_INFINITY,
}) {
    if (!trackRect || !safeViewport || trackRect.height <= 0) {
        return null;
    }

    if (isRectFullyInSafeViewport(trackRect, safeViewport)) {
        return null;
    }

    if (
        cardRect &&
        cardRect.height > 0 &&
        cardRect.height <= safeViewport.safeHeight
    ) {
        return computeCardScrollTargetY({
            cardRect,
            trackRect,
            scrollY,
            safeViewport,
            maxScrollY,
        });
    }

    const currentScrollY = Number(scrollY) || 0;
    const trackDocTop = currentScrollY + Number(trackRect.top);
    const trackDocBottom = currentScrollY + Number(trackRect.bottom);
    const { safeTop, safeBottom, safeHeight } = safeViewport;
    const margin = Math.min(
        TRACK_ROW_SCROLL_MARGIN,
        Math.max(4, Math.floor((safeHeight - trackRect.height) / 3)),
    );

    let targetY;
    if (trackRect.height >= safeHeight) {
        targetY = trackDocTop - safeTop;
    } else if (trackRect.bottom > safeBottom) {
        targetY = trackDocBottom - (safeBottom - margin);
        if (cardRect && cardRect.height > 0) {
            const maxCardScroll = currentScrollY + cardRect.bottom - safeBottom;
            if (trackDocBottom - maxCardScroll <= safeBottom) {
                targetY = Math.min(targetY, maxCardScroll);
            }
        }
    } else {
        targetY = trackDocTop - (safeTop + margin);
        if (cardRect && cardRect.height > 0) {
            const minCardScroll = currentScrollY + cardRect.top - safeTop;
            if (trackDocTop - minCardScroll >= safeTop) {
                targetY = Math.max(targetY, minCardScroll);
            }
        }
    }

    return clampScrollY(targetY, maxScrollY);
}

function clampScrollY(value, maxScrollY) {
    const clampedMin = Math.max(0, Number(value) || 0);
    if (Number.isFinite(maxScrollY) && maxScrollY >= 0) {
        return Math.round(Math.min(clampedMin, maxScrollY));
    }
    return Math.round(clampedMin);
}

export function getMaxScrollY() {
    const docEl = document.documentElement;
    const body = document.body;
    const scrollHeight = Math.max(
        docEl ? Number(docEl.scrollHeight) || 0 : 0,
        body ? Number(body.scrollHeight) || 0 : 0,
    );
    const viewportHeight =
        Number(window.innerHeight) ||
        (docEl ? Number(docEl.clientHeight) || 0 : 0);
    return Math.max(0, scrollHeight - viewportHeight);
}

export function measureSafeViewport({
    playerShell = null,
    targetElement = null,
    forScrollTarget = false,
    gap = DEFAULT_VIEWPORT_GAP,
} = {}) {
    const docEl = document.documentElement;
    const viewportHeight =
        Number(window.innerHeight) ||
        (docEl ? Number(docEl.clientHeight) || 0 : 0);
    const viewportWidth =
        Number(window.innerWidth) ||
        (docEl ? Number(docEl.clientWidth) || 0 : 0);
    const scrollY = Number(window.scrollY) || 0;
    const targetDocTop =
        targetElement instanceof Element
            ? scrollY + targetElement.getBoundingClientRect().top
            : null;

    const topChromeBottom = measureTopChromeBottom({
        viewportHeight,
        viewportWidth,
        scrollY,
        targetDocTop,
        forScrollTarget,
    });
    const bottomChromeTop = measureBottomChromeTop(playerShell, viewportHeight);

    return computeSafeViewportBounds({
        viewportHeight,
        topChromeBottom,
        bottomChromeTop,
        gap,
    });
}

function measureBottomChromeTop(playerShell, viewportHeight) {
    if (
        !(playerShell instanceof Element) ||
        playerShell.hidden ||
        !playerShell.isConnected
    ) {
        return viewportHeight;
    }

    const rect = playerShell.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 0 && rect.top < viewportHeight) {
        return rect.top;
    }

    return viewportHeight;
}

function measureTopChromeBottom({
    viewportHeight,
    viewportWidth,
    scrollY,
    targetDocTop,
    forScrollTarget,
}) {
    const candidates = new Set();

    for (const selector of KNOWN_TOP_CHROME_SELECTORS) {
        for (const node of document.querySelectorAll(selector)) {
            if (node instanceof Element) {
                candidates.add(node);
            }
        }
    }

    if (typeof document.elementsFromPoint === "function" && viewportWidth > 0) {
        const samplePoints = [
            [Math.round(viewportWidth * 0.5), 4],
            [Math.round(viewportWidth * 0.5), 44],
            [Math.round(viewportWidth * 0.25), 4],
        ];
        for (const [x, y] of samplePoints) {
            if (y >= viewportHeight) {
                continue;
            }
            for (const hit of document.elementsFromPoint(x, y)) {
                let current = hit;
                let depth = 0;
                while (
                    current instanceof Element &&
                    current !== document.body &&
                    current !== document.documentElement &&
                    depth < 5
                ) {
                    candidates.add(current);
                    current = current.parentElement;
                    depth += 1;
                }
            }
        }
    }

    const minWidth = Math.min(viewportWidth * 0.35, 320);
    const maxHeight = Math.max(120, viewportHeight * 0.4);
    let maxBottom = 0;

    for (const node of candidates) {
        if (
            node.id === "bcampx-player-host" ||
            node === document.body ||
            node === document.documentElement
        ) {
            continue;
        }

        const style = window.getComputedStyle(node);
        if (
            !style ||
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number.parseFloat(style.opacity) === 0
        ) {
            continue;
        }

        const position = style.position;
        if (position !== "fixed" && position !== "sticky") {
            continue;
        }

        const rect = node.getBoundingClientRect();
        const height = Math.max(0, rect.height, Number(node.clientHeight) || 0);
        const width = Math.max(0, rect.width, Number(node.clientWidth) || 0);
        if (height <= 0 || height > maxHeight || width < minWidth) {
            continue;
        }

        if (position === "fixed") {
            if (rect.top >= -4 && rect.top <= 24 && rect.bottom > 0) {
                maxBottom = Math.max(maxBottom, rect.bottom);
            }
            continue;
        }

        // position === "sticky"
        const configuredTop = Number.parseFloat(style.top);
        if (
            !Number.isFinite(configuredTop) ||
            configuredTop < 0 ||
            configuredTop > 120
        ) {
            continue;
        }

        const isCurrentlyStuck =
            rect.top <= configuredTop + 4 && rect.bottom > configuredTop;
        if (isCurrentlyStuck) {
            maxBottom = Math.max(maxBottom, rect.bottom);
        } else if (forScrollTarget) {
            const stickyDocTop = scrollY + rect.top;
            if (targetDocTop == null || targetDocTop > stickyDocTop) {
                maxBottom = Math.max(maxBottom, configuredTop + height);
            }
        }
    }

    return maxBottom;
}
