import {
    PLAYER_SHELL_CSS,
    STATE,
    VIEW_TOGGLE_GUIDE_KEY,
} from "../../state.js";
import { createSerialQueue } from "../../utils/async.js";
import { el, setBooleanPropertyIfChanged } from "../../utils/dom.js";
import { getExternalHostApi } from "../../utils/host-bridge.js";
import { storageGet, storageSet } from "../../utils/storage.js";

export const VIEW_TOGGLE_GUIDE_SHOW_DELAY_MS = 450;

const VIEW_TOGGLE_GUIDE_HOST_ID = "bcampx-view-toggle-guide-host";
const GUIDED_TOGGLE_CLASS = "bcampx-label-feed-toggle--guided";
const EDGE_MARGIN = 12;
const ANCHOR_GAP = 8;
const ARROW_EDGE_PADDING = 12;
const FALLBACK_BUBBLE_WIDTH = 248;
const FALLBACK_BUBBLE_HEIGHT = 36;

const viewToggleGuideQueue = createSerialQueue();

const guideRuntime = {
    latestState: null,
    activeToggleNode: null,
    activeFeedKind: "",
    activeBucket: "",
    host: null,
    bubble: null,
    showTimer: 0,
    repositionFrame: 0,
    listenersAttached: false,
    visible: false,
    suspended: false,
    showGeneration: 0,
};

export function resolveViewToggleGuideBucket(feedKind) {
    if (feedKind === "artist-music") {
        return "artistMusic";
    }
    if (feedKind === "fan-collection" || feedKind === "fan-wishlist") {
        return "fanCollection";
    }
    return "";
}

export function normalizeViewToggleGuideState(value) {
    const raw = value && typeof value === "object" ? value : {};
    return {
        artistMusic: Boolean(raw.artistMusic),
        fanCollection: Boolean(raw.fanCollection),
    };
}

export function shouldShowViewToggleGuide(state, feedKind) {
    const bucket = resolveViewToggleGuideBucket(feedKind);
    if (!bucket) {
        return false;
    }
    const normalized = normalizeViewToggleGuideState(state);
    return !normalized[bucket];
}

export function computeViewToggleGuidePlacement(
    toggleRect,
    bubbleSize = null,
    viewport = null,
) {
    const vpWidth = Math.max(
        1,
        Number(viewport && viewport.width) ||
            (typeof window !== "undefined" ? window.innerWidth : 0) ||
            1024,
    );
    const vpHeight = Math.max(
        1,
        Number(viewport && viewport.height) ||
            (typeof window !== "undefined" ? window.innerHeight : 0) ||
            768,
    );

    if (
        !toggleRect ||
        !(Number(toggleRect.width) > 0) ||
        !(Number(toggleRect.height) > 0)
    ) {
        return { visible: false };
    }

    const leftEdge = Number(toggleRect.left) || 0;
    const topEdge = Number(toggleRect.top) || 0;
    const rightEdge =
        toggleRect.right !== undefined
            ? Number(toggleRect.right)
            : leftEdge + Number(toggleRect.width);
    const bottomEdge =
        toggleRect.bottom !== undefined
            ? Number(toggleRect.bottom)
            : topEdge + Number(toggleRect.height);

    if (
        bottomEdge <= 0 ||
        topEdge >= vpHeight ||
        rightEdge <= 0 ||
        leftEdge >= vpWidth
    ) {
        return { visible: false };
    }

    const maxAllowedWidth = Math.max(120, vpWidth - EDGE_MARGIN * 2);
    const bubbleWidth = Math.min(
        maxAllowedWidth,
        Math.max(
            120,
            Number(bubbleSize && bubbleSize.width) || FALLBACK_BUBBLE_WIDTH,
        ),
    );
    const bubbleHeight = Math.max(
        28,
        Number(bubbleSize && bubbleSize.height) || FALLBACK_BUBBLE_HEIGHT,
    );

    const spaceBelow = vpHeight - bottomEdge - EDGE_MARGIN;
    const spaceAbove = topEdge - EDGE_MARGIN;
    const placement =
        spaceBelow >= bubbleHeight + ANCHOR_GAP || spaceBelow >= spaceAbove
            ? "below"
            : "above";

    const rawTop =
        placement === "below"
            ? bottomEdge + ANCHOR_GAP
            : topEdge - ANCHOR_GAP - bubbleHeight;
    const top = Math.max(
        EDGE_MARGIN,
        Math.min(vpHeight - EDGE_MARGIN - bubbleHeight, rawTop),
    );

    const anchorCenterX = leftEdge + Number(toggleRect.width) / 2;
    const idealLeft = anchorCenterX - bubbleWidth / 2;
    const left = Math.max(
        EDGE_MARGIN,
        Math.min(vpWidth - EDGE_MARGIN - bubbleWidth, idealLeft),
    );

    const minArrow = Math.min(ARROW_EDGE_PADDING, bubbleWidth / 2);
    const maxArrow = Math.max(minArrow, bubbleWidth - minArrow);
    const arrowLeft = Math.max(
        minArrow,
        Math.min(maxArrow, anchorCenterX - left),
    );

    return {
        visible: true,
        placement,
        left: Math.round(left),
        top: Math.round(top),
        arrowLeft: Math.round(arrowLeft),
    };
}

function isStandaloneSettingsPage() {
    return Boolean(
        typeof document !== "undefined" &&
            document.documentElement &&
            document.documentElement.getAttribute(
                "data-bcampx-standalone-settings",
            ) === "true",
    );
}

function clearPendingShowTimer() {
    if (guideRuntime.showTimer) {
        clearTimeout(guideRuntime.showTimer);
        guideRuntime.showTimer = 0;
    }
}

function clearPendingRepositionFrame() {
    if (
        guideRuntime.repositionFrame &&
        typeof cancelAnimationFrame === "function"
    ) {
        cancelAnimationFrame(guideRuntime.repositionFrame);
    }
    guideRuntime.repositionFrame = 0;
}

function setToggleGuidedHighlight(toggleNode, active) {
    if (toggleNode && toggleNode.classList) {
        toggleNode.classList.toggle(GUIDED_TOGGLE_CLASS, Boolean(active));
    }
}

function handleViewportMutation() {
    if (!guideRuntime.visible || guideRuntime.repositionFrame) {
        return;
    }
    if (typeof requestAnimationFrame === "function") {
        guideRuntime.repositionFrame = requestAnimationFrame(() => {
            guideRuntime.repositionFrame = 0;
            repositionViewToggleGuide();
        });
        return;
    }
    repositionViewToggleGuide();
}

function handleGuideKeydown(event) {
    if (
        guideRuntime.visible &&
        event &&
        event.key === "Escape" &&
        guideRuntime.activeFeedKind
    ) {
        void markViewToggleGuideSeen(guideRuntime.activeFeedKind);
    }
}

function attachGuideListeners() {
    if (guideRuntime.listenersAttached || typeof window === "undefined") {
        return;
    }
    guideRuntime.listenersAttached = true;
    window.addEventListener("scroll", handleViewportMutation, {
        capture: true,
        passive: true,
    });
    window.addEventListener("resize", handleViewportMutation, {
        passive: true,
    });
    window.addEventListener("keydown", handleGuideKeydown, true);
}

function detachGuideListeners() {
    clearPendingRepositionFrame();
    if (!guideRuntime.listenersAttached || typeof window === "undefined") {
        return;
    }
    guideRuntime.listenersAttached = false;
    window.removeEventListener("scroll", handleViewportMutation, true);
    window.removeEventListener("resize", handleViewportMutation);
    window.removeEventListener("keydown", handleGuideKeydown, true);
}

function hideGuideDom() {
    guideRuntime.visible = false;
    detachGuideListeners();
    setToggleGuidedHighlight(guideRuntime.activeToggleNode, false);
    if (guideRuntime.bubble) {
        setBooleanPropertyIfChanged(guideRuntime.bubble, "hidden", true);
    }
}

function ensureGuideDom() {
    if (
        guideRuntime.host &&
        guideRuntime.host.isConnected &&
        guideRuntime.host.ownerDocument === document &&
        guideRuntime.bubble
    ) {
        return guideRuntime.bubble;
    }
    if (typeof document === "undefined" || !document.body) {
        return null;
    }

    const existingHost = document.getElementById(VIEW_TOGGLE_GUIDE_HOST_ID);
    if (existingHost) {
        existingHost.remove();
    }

    const host = el("div", { id: VIEW_TOGGLE_GUIDE_HOST_ID });
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483645";
    host.style.pointerEvents = "none";

    const shadowRoot = host.attachShadow({ mode: "open" });
    shadowRoot.append(el("style", { text: PLAYER_SHELL_CSS }));

    const dismiss = () => {
        if (guideRuntime.activeFeedKind) {
            void markViewToggleGuideSeen(guideRuntime.activeFeedKind);
        } else {
            hideGuideDom();
        }
    };

    const confirmButton = el("button", {
        type: "button",
        className: "bcampx-view-toggle-guide__confirm",
        text: "Got it",
        on: { click: dismiss },
    });

    const bubble = el(
        "aside",
        {
            className: "bcampx-view-toggle-guide",
            hidden: true,
            attrs: {
                role: "status",
                "aria-label": "Switch view tip",
            },
        },
        el("span", {
            className: "bcampx-view-toggle-guide__arrow",
            attrs: { "aria-hidden": "true" },
        }),
        el("span", {
            className: "bcampx-view-toggle-guide__text",
            text: "Switch between feed and grid",
        }),
        confirmButton,
    );

    shadowRoot.append(bubble);
    document.body.appendChild(host);
    guideRuntime.host = host;
    guideRuntime.bubble = bubble;
    return bubble;
}

function isToggleElementVisible(toggleNode) {
    if (!toggleNode || !toggleNode.isConnected || toggleNode.hidden) {
        return false;
    }
    if (typeof toggleNode.getBoundingClientRect !== "function") {
        return false;
    }
    const rect = toggleNode.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
}

function positionGuideBubble(bubble, toggleNode) {
    if (!bubble || !isToggleElementVisible(toggleNode)) {
        if (bubble) {
            setBooleanPropertyIfChanged(bubble, "hidden", true);
        }
        setToggleGuidedHighlight(toggleNode, false);
        return false;
    }

    const wasHidden = bubble.hidden;
    if (wasHidden) {
        bubble.style.visibility = "hidden";
        bubble.hidden = false;
    }

    const bubbleRect =
        typeof bubble.getBoundingClientRect === "function"
            ? bubble.getBoundingClientRect()
            : null;
    const placement = computeViewToggleGuidePlacement(
        toggleNode.getBoundingClientRect(),
        bubbleRect && bubbleRect.width > 0 && bubbleRect.height > 0
            ? { width: bubbleRect.width, height: bubbleRect.height }
            : null,
    );

    if (!placement.visible) {
        bubble.hidden = true;
        bubble.style.visibility = "";
        setToggleGuidedHighlight(toggleNode, false);
        return false;
    }

    bubble.setAttribute("data-placement", placement.placement);
    bubble.style.left = `${placement.left}px`;
    bubble.style.top = `${placement.top}px`;
    bubble.style.setProperty(
        "--bcampx-guide-arrow-left",
        `${placement.arrowLeft}px`,
    );
    bubble.style.visibility = "";
    setBooleanPropertyIfChanged(bubble, "hidden", false);
    setToggleGuidedHighlight(toggleNode, true);
    return true;
}

function showGuideNow() {
    if (
        guideRuntime.suspended ||
        isStandaloneSettingsPage() ||
        !guideRuntime.activeToggleNode ||
        !shouldShowViewToggleGuide(
            guideRuntime.latestState,
            guideRuntime.activeFeedKind,
        )
    ) {
        return false;
    }

    const bubble = ensureGuideDom();
    if (!bubble) {
        return false;
    }

    const positioned = positionGuideBubble(bubble, guideRuntime.activeToggleNode);
    guideRuntime.visible = true;
    attachGuideListeners();
    return positioned;
}

async function readViewToggleGuideState() {
    const stored = await storageGet(VIEW_TOGGLE_GUIDE_KEY, null);
    const normalized = normalizeViewToggleGuideState(stored);
    guideRuntime.latestState = normalized;
    return normalized;
}

function subscribeToViewToggleGuideChanges() {
    if (STATE.viewToggleGuideUnsubscribe) {
        return;
    }

    const handleValue = (nextValue) => {
        const normalized = normalizeViewToggleGuideState(nextValue);
        guideRuntime.latestState = normalized;
        if (
            guideRuntime.activeFeedKind &&
            !shouldShowViewToggleGuide(normalized, guideRuntime.activeFeedKind)
        ) {
            clearPendingShowTimer();
            hideGuideDom();
        }
    };

    const host = getExternalHostApi();
    if (host && typeof host.subscribeStorageKey === "function") {
        STATE.viewToggleGuideUnsubscribe = host.subscribeStorageKey(
            VIEW_TOGGLE_GUIDE_KEY,
            handleValue,
        );
        return;
    }

    try {
        if (typeof GM_addValueChangeListener === "function") {
            const listenerId = GM_addValueChangeListener(
                VIEW_TOGGLE_GUIDE_KEY,
                (_key, _oldValue, newValue, remote) => {
                    if (remote !== false) {
                        handleValue(newValue);
                    }
                },
            );
            STATE.viewToggleGuideUnsubscribe = () => {
                if (typeof GM_removeValueChangeListener === "function") {
                    GM_removeValueChangeListener(listenerId);
                }
            };
        }
    } catch (_error) {}
}

export function maybeShowViewToggleGuide({
    toggleNode,
    feedKind,
    delayMs = VIEW_TOGGLE_GUIDE_SHOW_DELAY_MS,
} = {}) {
    const bucket = resolveViewToggleGuideBucket(feedKind);
    if (!bucket || !toggleNode || isStandaloneSettingsPage()) {
        return Promise.resolve(false);
    }

    subscribeToViewToggleGuideChanges();
    if (
        guideRuntime.activeToggleNode &&
        guideRuntime.activeToggleNode !== toggleNode
    ) {
        setToggleGuidedHighlight(guideRuntime.activeToggleNode, false);
    }
    guideRuntime.activeToggleNode = toggleNode;
    guideRuntime.activeFeedKind = feedKind;
    guideRuntime.activeBucket = bucket;
    guideRuntime.suspended = false;
    const generation = ++guideRuntime.showGeneration;

    return viewToggleGuideQueue(async () => {
        const current = await readViewToggleGuideState();
        if (
            generation !== guideRuntime.showGeneration ||
            guideRuntime.suspended
        ) {
            return false;
        }
        if (!shouldShowViewToggleGuide(current, feedKind)) {
            clearPendingShowTimer();
            hideGuideDom();
            return false;
        }

        if (guideRuntime.visible) {
            repositionViewToggleGuide();
            return true;
        }

        clearPendingShowTimer();
        const timeoutMs = Math.max(0, Number(delayMs) || 0);
        if (timeoutMs === 0) {
            return showGuideNow();
        }

        guideRuntime.showTimer = setTimeout(() => {
            guideRuntime.showTimer = 0;
            if (generation !== guideRuntime.showGeneration) {
                return;
            }
            showGuideNow();
        }, timeoutMs);
        return true;
    });
}

export function repositionViewToggleGuide() {
    if (!guideRuntime.visible || guideRuntime.suspended) {
        return false;
    }
    if (!guideRuntime.bubble || !guideRuntime.activeToggleNode) {
        return false;
    }
    return positionGuideBubble(guideRuntime.bubble, guideRuntime.activeToggleNode);
}

export function suspendViewToggleGuide() {
    guideRuntime.suspended = true;
    guideRuntime.showGeneration += 1;
    clearPendingShowTimer();
    hideGuideDom();
}

export function markViewToggleGuideSeen(feedKind = "") {
    const targetKind = feedKind || guideRuntime.activeFeedKind;
    const bucket = resolveViewToggleGuideBucket(targetKind);

    guideRuntime.showGeneration += 1;
    clearPendingShowTimer();
    hideGuideDom();

    if (!bucket) {
        return Promise.resolve(false);
    }

    const base = normalizeViewToggleGuideState(guideRuntime.latestState);
    guideRuntime.latestState = {
        ...base,
        [bucket]: true,
    };

    return viewToggleGuideQueue(async () => {
        const current = await readViewToggleGuideState();
        if (current[bucket]) {
            return true;
        }
        const nextState = {
            ...current,
            [bucket]: true,
        };
        guideRuntime.latestState = nextState;
        return storageSet(VIEW_TOGGLE_GUIDE_KEY, nextState);
    });
}
