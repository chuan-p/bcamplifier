import {
    DEFAULT_KEYBOARD_SHORTCUTS,
    SHORTCUT_ACTIONS,
    eventToShortcutCombo,
    normalizeKeyboardShortcuts,
} from "../../utils/shortcuts.js";

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const MEDIA_TAGS = new Set(["AUDIO", "VIDEO"]);
const MEDIA_NATIVE_SEEK_COMBOS = new Set([
    "ArrowLeft",
    "ArrowRight",
    "Shift+ArrowLeft",
    "Shift+ArrowRight",
]);
const NORMALIZED_BINDINGS_CACHE = new WeakMap();

function getCachedBindings(bindings) {
    if (!bindings || typeof bindings !== "object") {
        return DEFAULT_KEYBOARD_SHORTCUTS;
    }

    let cached = NORMALIZED_BINDINGS_CACHE.get(bindings);
    if (!cached) {
        cached = normalizeKeyboardShortcuts(bindings);
        NORMALIZED_BINDINGS_CACHE.set(bindings, cached);
    }
    return cached;
}

function getEventElements(event) {
    if (event && typeof event.composedPath === "function") {
        const path = event.composedPath().filter(
            (node) => node && typeof node === "object" && node.nodeType === 1,
        );
        if (path.length) {
            return path;
        }
    }

    if (event && event.target && event.target.nodeType === 1) {
        return [event.target];
    }

    return [];
}

function isEditableElement(node) {
    if (!node || typeof node !== "object") {
        return false;
    }

    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
    if (EDITABLE_TAGS.has(tag)) {
        return true;
    }

    if (node.isContentEditable) {
        return true;
    }

    if (typeof node.getAttribute === "function") {
        const contentEditable = node.getAttribute("contenteditable");
        if (contentEditable === "" || contentEditable === "true") {
            return true;
        }
    }

    return false;
}

function isMediaElement(node) {
    if (!node || typeof node !== "object") {
        return false;
    }

    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
    return MEDIA_TAGS.has(tag);
}

function isInteractiveForActivationKey(node) {
    if (!node || typeof node !== "object") {
        return false;
    }

    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
    if (tag === "BUTTON" || tag === "SUMMARY" || MEDIA_TAGS.has(tag)) {
        return true;
    }

    if (
        tag === "A" &&
        typeof node.hasAttribute === "function" &&
        node.hasAttribute("href")
    ) {
        return true;
    }

    if (typeof node.getAttribute === "function") {
        const role = (node.getAttribute("role") || "").toLowerCase();
        if (role === "button" || role === "link" || role === "menuitem") {
            return true;
        }
    }

    return false;
}

export function resolvePlayerShortcutAction(
    event,
    { enabled = true, hasActiveTrack = false, bindings = null } = {},
) {
    if (!enabled || !hasActiveTrack || !event) {
        return null;
    }

    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        return null;
    }

    const elements = getEventElements(event);
    if (elements.some(isEditableElement)) {
        return null;
    }

    const combo = eventToShortcutCombo(event);
    if (!combo) {
        return null;
    }

    if (
        (combo === "Space" || combo === "Enter") &&
        elements.some(isInteractiveForActivationKey)
    ) {
        return null;
    }

    if (
        MEDIA_NATIVE_SEEK_COMBOS.has(combo) &&
        elements.some(isMediaElement)
    ) {
        return null;
    }

    const activeBindings = getCachedBindings(bindings);

    for (const descriptor of SHORTCUT_ACTIONS) {
        const list = activeBindings[descriptor.id];
        if (!Array.isArray(list) || !list.includes(combo)) {
            continue;
        }
        if (event.repeat && !descriptor.allowRepeat) {
            return null;
        }
        return { ...descriptor.action };
    }

    return null;
}

export function createPlayerShortcutKeydownHandler({
    isEnabled,
    hasActiveTrack,
    getBindings = null,
    onAction,
}) {
    return (event) => {
        const action = resolvePlayerShortcutAction(event, {
            enabled: typeof isEnabled === "function" ? !!isEnabled() : true,
            hasActiveTrack:
                typeof hasActiveTrack === "function" ? !!hasActiveTrack() : false,
            bindings: typeof getBindings === "function" ? getBindings() : null,
        });
        if (!action) {
            return;
        }

        const handled =
            typeof onAction === "function" ? onAction(action, event) : false;
        if (handled !== false && typeof event.preventDefault === "function") {
            event.preventDefault();
        }
    };
}

export function seekAudioElement(audio, deltaSeconds) {
    if (!audio) {
        return false;
    }

    const duration = Number(audio.duration);
    const hasLoadedMedia =
        (Number.isFinite(duration) && duration > 0) ||
        Number(audio.readyState) > 0 ||
        Boolean(audio.currentSrc || audio.src);
    if (!hasLoadedMedia) {
        return false;
    }

    const delta = Number(deltaSeconds) || 0;
    const current = Number(audio.currentTime) || 0;
    const nextTime =
        Number.isFinite(duration) && duration > 0
            ? Math.min(Math.max(0, current + delta), duration)
            : Math.max(0, current + delta);
    audio.currentTime = nextTime;
    return true;
}

export function toggleAudioMute(audio) {
    if (!audio) {
        return false;
    }

    audio.muted = !audio.muted;
    return true;
}
