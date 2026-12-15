import { APP_ICON_DATA_URL, STATE, SUPPORT_PROMPT_KEY } from "../../state.js";
import { createPlayerIcon } from "../../ui/player-icons.js";
import { createSerialQueue } from "../../utils/async.js";
import { el, setBooleanPropertyIfChanged } from "../../utils/dom.js";
import { getExternalHostApi } from "../../utils/host-bridge.js";
import { storageGet, storageSet } from "../../utils/storage.js";
import { KOFI_SUPPORT_URL, resolveReviewLink } from "../../utils/support-links.js";

export const SUPPORT_PROMPT_MIN_ACTIVE_DAYS = 7;
export const SUPPORT_PROMPT_MIN_PLAY_COUNT = 20;
export const SUPPORT_PROMPT_SHOW_DELAY_MS = 3500;

const CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VALID_STATUSES = new Set(["pending", "dismissed", "completed"]);

const supportPromptQueue = createSerialQueue();

const supportPromptRuntime = {
    latestState: null,
    showTimer: 0,
    shownBanner: null,
};

export function formatLocalCalendarDay(date = new Date()) {
    const target = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(target.getTime())) {
        return "";
    }
    const year = String(target.getFullYear());
    const month = String(target.getMonth() + 1).padStart(2, "0");
    const day = String(target.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

export function normalizeSupportPromptState(value) {
    const raw = value && typeof value === "object" ? value : {};
    const status = VALID_STATUSES.has(raw.status) ? raw.status : "pending";

    let parsedActiveDays = 0;
    let lastActiveDay =
        typeof raw.lastActiveDay === "string" &&
        CALENDAR_DAY_PATTERN.test(raw.lastActiveDay)
            ? raw.lastActiveDay
            : "";

    if (Array.isArray(raw.activeDays)) {
        const seen = new Set();
        for (const entry of raw.activeDays) {
            if (typeof entry === "string" && CALENDAR_DAY_PATTERN.test(entry)) {
                seen.add(entry);
                lastActiveDay = entry;
            }
        }
        parsedActiveDays = seen.size;
    } else {
        const numericDays = Math.floor(Number(raw.activeDays));
        parsedActiveDays =
            Number.isFinite(numericDays) && numericDays > 0 ? numericDays : 0;
    }
    const activeDays = Math.min(
        parsedActiveDays,
        SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
    );

    const parsedPlayCount = Math.floor(Number(raw.playCount));
    const playCount =
        Number.isFinite(parsedPlayCount) && parsedPlayCount > 0
            ? Math.min(parsedPlayCount, SUPPORT_PROMPT_MIN_PLAY_COUNT)
            : 0;

    const parsedResolvedAt = Number(raw.resolvedAt);
    const resolvedAt =
        Number.isFinite(parsedResolvedAt) && parsedResolvedAt > 0
            ? parsedResolvedAt
            : 0;

    return {
        activeDays,
        lastActiveDay,
        playCount,
        status,
        resolvedAt,
    };
}

export function isSupportPromptEligible(state) {
    const normalized = normalizeSupportPromptState(state);
    return (
        normalized.status === "pending" &&
        normalized.activeDays >= SUPPORT_PROMPT_MIN_ACTIVE_DAYS &&
        normalized.playCount >= SUPPORT_PROMPT_MIN_PLAY_COUNT
    );
}

export function applySupportPromptUsage(
    state,
    { day = "", incrementPlay = false } = {},
) {
    const current = normalizeSupportPromptState(state);
    if (current.status !== "pending") {
        return { nextState: current, changed: false };
    }

    let changed = false;
    let activeDays = current.activeDays;
    let lastActiveDay = current.lastActiveDay;
    if (
        typeof day === "string" &&
        CALENDAR_DAY_PATTERN.test(day) &&
        activeDays < SUPPORT_PROMPT_MIN_ACTIVE_DAYS &&
        day !== lastActiveDay
    ) {
        activeDays += 1;
        lastActiveDay = day;
        changed = true;
    }

    let playCount = current.playCount;
    if (incrementPlay && playCount < SUPPORT_PROMPT_MIN_PLAY_COUNT) {
        playCount += 1;
        changed = true;
    }

    if (!changed) {
        return { nextState: current, changed: false };
    }

    return {
        nextState: {
            activeDays,
            lastActiveDay,
            playCount,
            status: current.status,
            resolvedAt: current.resolvedAt,
        },
        changed: true,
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
    if (supportPromptRuntime.showTimer) {
        clearTimeout(supportPromptRuntime.showTimer);
        supportPromptRuntime.showTimer = 0;
    }
}

function canScheduleSupportPrompt() {
    if (isStandaloneSettingsPage() || STATE.playerSettingsOpen) {
        return false;
    }
    return isSupportPromptEligible(supportPromptRuntime.latestState);
}

function canDisplaySupportPromptNow() {
    if (!canScheduleSupportPrompt()) {
        return false;
    }
    const ui = STATE.playerUi;
    return Boolean(ui && ui.shell && !ui.shell.hidden && ui.supportPrompt);
}

function hasAlreadyShownInSession() {
    const shownBanner = supportPromptRuntime.shownBanner;
    const currentBanner = STATE.playerUi && STATE.playerUi.supportPrompt;
    return Boolean(
        shownBanner &&
            shownBanner.isConnected &&
            currentBanner &&
            currentBanner === shownBanner,
    );
}

function showSupportPromptBannerNow() {
    if (!canDisplaySupportPromptNow()) {
        return false;
    }
    const ui = STATE.playerUi;
    supportPromptRuntime.shownBanner = ui.supportPrompt;
    setBooleanPropertyIfChanged(ui.supportPrompt, "hidden", false);
    return true;
}

function scheduleSupportPromptDisplay(delayMs = SUPPORT_PROMPT_SHOW_DELAY_MS) {
    if (
        hasAlreadyShownInSession() ||
        supportPromptRuntime.showTimer ||
        !canScheduleSupportPrompt()
    ) {
        return;
    }
    const timeoutMs = Math.max(0, Number(delayMs) || 0);
    supportPromptRuntime.showTimer = setTimeout(() => {
        supportPromptRuntime.showTimer = 0;
        showSupportPromptBannerNow();
    }, timeoutMs);
}

export function hideSupportPromptBanner() {
    clearPendingShowTimer();
    const ui = STATE.playerUi;
    if (ui && ui.supportPrompt) {
        setBooleanPropertyIfChanged(ui.supportPrompt, "hidden", true);
    }
}

async function readSupportPromptState() {
    const stored = await storageGet(SUPPORT_PROMPT_KEY, null);
    const normalized = normalizeSupportPromptState(stored);
    supportPromptRuntime.latestState = normalized;
    return normalized;
}

function resolveSupportPrompt(status) {
    if (status !== "dismissed" && status !== "completed") {
        return Promise.resolve(false);
    }

    hideSupportPromptBanner();
    const base = normalizeSupportPromptState(supportPromptRuntime.latestState);
    supportPromptRuntime.latestState = {
        ...base,
        status,
        resolvedAt: Date.now(),
    };

    return supportPromptQueue(async () => {
        const current = await readSupportPromptState();
        if (current.status === "completed") {
            return true;
        }
        if (current.status === status) {
            return true;
        }
        const nextState = {
            ...current,
            status,
            resolvedAt: Date.now(),
        };
        supportPromptRuntime.latestState = nextState;
        return storageSet(SUPPORT_PROMPT_KEY, nextState);
    });
}

export function markSupportPromptCompleted() {
    return resolveSupportPrompt("completed");
}

export function recordSupportPromptActiveDay({ date = new Date() } = {}) {
    if (isStandaloneSettingsPage()) {
        return Promise.resolve(null);
    }
    const day = formatLocalCalendarDay(date);
    return supportPromptQueue(async () => {
        const current = await readSupportPromptState();
        const { nextState, changed } = applySupportPromptUsage(current, {
            day,
            incrementPlay: false,
        });
        supportPromptRuntime.latestState = nextState;
        if (changed) {
            await storageSet(SUPPORT_PROMPT_KEY, nextState);
        }
        return nextState;
    });
}

export function recordSupportPromptPlayback({
    date = new Date(),
    delayMs = SUPPORT_PROMPT_SHOW_DELAY_MS,
    incrementPlay = true,
} = {}) {
    if (isStandaloneSettingsPage()) {
        return Promise.resolve(null);
    }
    const day = formatLocalCalendarDay(date);
    return supportPromptQueue(async () => {
        const current = await readSupportPromptState();
        if (current.status !== "pending") {
            hideSupportPromptBanner();
            return current;
        }

        const { nextState, changed } = applySupportPromptUsage(current, {
            day,
            incrementPlay: Boolean(incrementPlay),
        });
        supportPromptRuntime.latestState = nextState;
        if (changed) {
            await storageSet(SUPPORT_PROMPT_KEY, nextState);
        }
        if (isSupportPromptEligible(nextState)) {
            scheduleSupportPromptDisplay(delayMs);
        }
        return nextState;
    });
}

export function subscribeToSupportPromptChanges() {
    if (STATE.supportPromptUnsubscribe) {
        return;
    }

    const handleValue = (nextValue) => {
        const normalized = normalizeSupportPromptState(nextValue);
        supportPromptRuntime.latestState = normalized;
        if (normalized.status !== "pending") {
            hideSupportPromptBanner();
            return;
        }
        if (canDisplaySupportPromptNow()) {
            scheduleSupportPromptDisplay();
        }
    };

    const host = getExternalHostApi();
    if (host && typeof host.subscribeStorageKey === "function") {
        STATE.supportPromptUnsubscribe = host.subscribeStorageKey(
            SUPPORT_PROMPT_KEY,
            handleValue,
        );
        return;
    }

    try {
        if (typeof GM_addValueChangeListener === "function") {
            const listenerId = GM_addValueChangeListener(
                SUPPORT_PROMPT_KEY,
                (_key, _oldValue, newValue, remote) => {
                    if (remote !== false) {
                        handleValue(newValue);
                    }
                },
            );
            STATE.supportPromptUnsubscribe = () => {
                if (typeof GM_removeValueChangeListener === "function") {
                    GM_removeValueChangeListener(listenerId);
                }
            };
        }
    } catch (_error) {}
}

export function createSupportPromptBanner() {
    const reviewLink = resolveReviewLink();

    const reviewAnchor = el("a", {
        className: "bcampx-support-prompt-link bcampx-support-prompt-link--primary",
        href: reviewLink.href,
        target: "_blank",
        rel: "noopener noreferrer",
        text: "Leave a review",
        attrs: { title: reviewLink.meta },
        on: {
            click: () => {
                void resolveSupportPrompt("completed");
            },
        },
    });

    const donateAnchor = el("a", {
        className: "bcampx-support-prompt-link",
        href: KOFI_SUPPORT_URL,
        target: "_blank",
        rel: "noopener noreferrer",
        text: "Donate on Ko-fi",
        attrs: { title: "ko-fi.com/chuan_p" },
        on: {
            click: () => {
                void resolveSupportPrompt("completed");
            },
        },
    });

    const dismissButton = el(
        "button",
        {
            type: "button",
            className: "bcampx-support-prompt-close",
            attrs: {
                "aria-label": "Dismiss",
                title: "Dismiss",
            },
            on: {
                click: () => {
                    void resolveSupportPrompt("dismissed");
                },
            },
        },
        createPlayerIcon("close"),
    );

    const iconNode = APP_ICON_DATA_URL
        ? el("img", {
              className: "bcampx-support-prompt-icon",
              src: APP_ICON_DATA_URL,
              alt: "",
              width: 22,
              height: 22,
              draggable: false,
              attrs: { "aria-hidden": "true" },
          })
        : null;

    return el(
        "aside",
        {
            className: "bcampx-support-prompt",
            hidden: true,
            attrs: {
                role: "status",
                "aria-label": "Support Bandcamplifier",
            },
        },
        el(
            "div",
            "bcampx-support-prompt-lead",
            iconNode,
            el("span", {
                className: "bcampx-support-prompt-text",
                text: "Enjoying Bandcamplifier?",
            }),
        ),
        el(
            "div",
            "bcampx-support-prompt-actions",
            reviewAnchor,
            donateAnchor,
            dismissButton,
        ),
    );
}
