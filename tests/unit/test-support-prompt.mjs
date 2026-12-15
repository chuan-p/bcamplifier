import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { STATE, SUPPORT_PROMPT_KEY } from "../../src/state.js";
import { isCacheStorageKey } from "../../src/utils/storage.js";
import { KOFI_SUPPORT_URL, resolveReviewLink } from "../../src/utils/support-links.js";
import {
    SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
    SUPPORT_PROMPT_MIN_PLAY_COUNT,
    applySupportPromptUsage,
    createSupportPromptBanner,
    formatLocalCalendarDay,
    hideSupportPromptBanner,
    isSupportPromptEligible,
    markSupportPromptCompleted,
    normalizeSupportPromptState,
    recordSupportPromptActiveDay,
    recordSupportPromptPlayback,
    subscribeToSupportPromptChanges,
} from "../../src/features/player/support-prompt.js";
import { createPlayerSettingsMenu } from "../../src/features/player/player-settings.js";

function withDom(fn) {
    const win = new Window({ url: "https://bandcamp.com/testfan/feed" });
    const prev = {
        window: globalThis.window,
        document: globalThis.document,
        Element: globalThis.Element,
        HTMLElement: globalThis.HTMLElement,
        Node: globalThis.Node,
        Event: globalThis.Event,
        KeyboardEvent: globalThis.KeyboardEvent,
        navigatorDescriptor: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
        host: globalThis.__BCAMPX_HOST__,
        playerUi: STATE.playerUi,
        playerHost: STATE.playerHost,
        playerSettingsOpen: STATE.playerSettingsOpen,
        supportPromptUnsubscribe: STATE.supportPromptUnsubscribe,
    };

    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.Element = win.Element;
    globalThis.HTMLElement = win.HTMLElement;
    globalThis.Node = win.Node;
    globalThis.Event = win.Event;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    Object.defineProperty(globalThis, "navigator", {
        value: win.navigator,
        configurable: true,
        writable: true,
    });
    STATE.playerSettingsOpen = false;
    STATE.supportPromptUnsubscribe = null;

    const cleanup = () => {
        hideSupportPromptBanner();
        if (typeof STATE.supportPromptUnsubscribe === "function") {
            STATE.supportPromptUnsubscribe();
        }
        STATE.supportPromptUnsubscribe = prev.supportPromptUnsubscribe;
        STATE.playerUi = prev.playerUi;
        STATE.playerHost = prev.playerHost;
        STATE.playerSettingsOpen = prev.playerSettingsOpen;
        globalThis.__BCAMPX_HOST__ = prev.host;
        globalThis.window = prev.window;
        globalThis.document = prev.document;
        globalThis.Element = prev.Element;
        globalThis.HTMLElement = prev.HTMLElement;
        globalThis.Node = prev.Node;
        globalThis.Event = prev.Event;
        globalThis.KeyboardEvent = prev.KeyboardEvent;
        if (prev.navigatorDescriptor) {
            Object.defineProperty(globalThis, "navigator", prev.navigatorDescriptor);
        } else {
            delete globalThis.navigator;
        }
        win.close();
    };

    return Promise.resolve()
        .then(() => fn(win))
        .finally(cleanup);
}

function createMemoryHost(initial = {}, { kind = "webextension" } = {}) {
    const store = new Map(Object.entries(initial));
    const listeners = new Map();
    let setCalls = 0;

    return {
        store,
        getSetCalls: () => setCalls,
        emitRemote(key, value) {
            store.set(key, value);
            const subs = listeners.get(key) || [];
            subs.forEach((cb) => cb(value));
        },
        host: {
            kind,
            storageGet: async (key, fallback) =>
                store.has(key) ? store.get(key) : fallback,
            storageSet: async (key, value) => {
                setCalls += 1;
                store.set(key, value);
                return true;
            },
            subscribeStorageKey: (key, callback) => {
                const list = listeners.get(key) || [];
                list.push(callback);
                listeners.set(key, list);
                return () => {
                    const current = listeners.get(key) || [];
                    listeners.set(
                        key,
                        current.filter((item) => item !== callback),
                    );
                };
            },
        },
    };
}

test("support prompt storage key is preserved when clearing cache", () => {
    assert.equal(isCacheStorageKey(SUPPORT_PROMPT_KEY), false);
});

test("support prompt pure state normalization and eligibility", () => {
    assert.equal(formatLocalCalendarDay(new Date(2026, 0, 5)), "2026-01-05");
    assert.equal(formatLocalCalendarDay("not-a-date"), "");

    const normalized = normalizeSupportPromptState({
        activeDays: 2,
        lastActiveDay: "bad",
        playCount: 999,
        status: "unknown",
        resolvedAt: -5,
    });
    assert.deepEqual(normalized, {
        activeDays: 2,
        lastActiveDay: "",
        playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT,
        status: "pending",
        resolvedAt: 0,
    });
    assert.equal(isSupportPromptEligible(normalized), false);

    // Legacy array payloads still normalize cleanly
    const migrated = normalizeSupportPromptState({
        activeDays: ["2026-01-01", "2026-01-01", "2026-01-02"],
        playCount: 3,
        status: "pending",
    });
    assert.deepEqual(migrated, {
        activeDays: 2,
        lastActiveDay: "2026-01-02",
        playCount: 3,
        status: "pending",
        resolvedAt: 0,
    });

    let state = normalizeSupportPromptState(null);
    for (let i = 1; i <= SUPPORT_PROMPT_MIN_ACTIVE_DAYS; i += 1) {
        const day = `2026-02-${String(i).padStart(2, "0")}`;
        const updated = applySupportPromptUsage(state, { day, incrementPlay: false });
        assert.equal(updated.changed, true);
        state = updated.nextState;
        // Repeating the same day does not increment again
        assert.equal(
            applySupportPromptUsage(state, { day, incrementPlay: false }).changed,
            false,
        );
    }
    assert.equal(state.activeDays, SUPPORT_PROMPT_MIN_ACTIVE_DAYS);
    assert.equal(state.lastActiveDay, "2026-02-07");
    assert.equal(isSupportPromptEligible(state), false);

    // Adding an extra day after hitting the cap produces no further writes
    const extraDay = applySupportPromptUsage(state, {
        day: "2026-02-20",
        incrementPlay: false,
    });
    assert.equal(extraDay.changed, false);

    for (let i = 0; i < SUPPORT_PROMPT_MIN_PLAY_COUNT; i += 1) {
        const updated = applySupportPromptUsage(state, {
            day: "2026-02-07",
            incrementPlay: true,
        });
        assert.equal(updated.changed, true);
        state = updated.nextState;
    }
    assert.equal(isSupportPromptEligible(state), true);

    // Once both thresholds are satisfied, further plays do not trigger storage writes
    const afterEligible = applySupportPromptUsage(state, {
        day: "2026-02-25",
        incrementPlay: true,
    });
    assert.equal(afterEligible.changed, false);

    // Dismissed or completed states are never eligible and never mutate
    const dismissed = { ...state, status: "dismissed", resolvedAt: 123 };
    assert.equal(isSupportPromptEligible(dismissed), false);
    assert.equal(
        applySupportPromptUsage(dismissed, { day: "2026-03-01", incrementPlay: true })
            .changed,
        false,
    );
});

test("resolveReviewLink routes to Greasy Fork, Chrome Web Store, and Firefox Add-ons", async () => {
    await withDom(() => {
        globalThis.__BCAMPX_HOST__ = null;
        assert.match(resolveReviewLink().href, /greasyfork\.org/);

        globalThis.__BCAMPX_HOST__ = { kind: "webextension" };
        Object.defineProperty(globalThis, "navigator", {
            value: { userAgent: "Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36" },
            configurable: true,
            writable: true,
        });
        assert.match(resolveReviewLink().href, /chromewebstore\.google\.com/);

        Object.defineProperty(globalThis, "navigator", {
            value: { userAgent: "Mozilla/5.0 Gecko/20100101 Firefox/135.0" },
            configurable: true,
            writable: true,
        });
        assert.match(resolveReviewLink().href, /addons\.mozilla\.org/);
    });
});

test("support prompt banner shows once eligible and persists dismissal / completion", async () => {
    await withDom(async (win) => {
        const memory = createMemoryHost({
            [SUPPORT_PROMPT_KEY]: {
                activeDays: SUPPORT_PROMPT_MIN_ACTIVE_DAYS - 1,
                lastActiveDay: "2026-12-06",
                playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT - 1,
                status: "pending",
                resolvedAt: 0,
            },
        });
        globalThis.__BCAMPX_HOST__ = memory.host;

        const shell = win.document.createElement("section");
        shell.hidden = false;
        const banner = createSupportPromptBanner();
        shell.append(banner);
        win.document.body.append(shell);
        STATE.playerUi = { shell, supportPrompt: banner };
        subscribeToSupportPromptChanges();

        assert.equal(banner.hidden, true);
        assert.match(banner.textContent, /Enjoying Bandcamplifier\?/);
        const links = Array.from(banner.querySelectorAll("a"));
        assert.equal(links.length, 2);
        assert.equal(links[0].textContent, "Leave a review");
        assert.equal(links[1].textContent, "Donate on Ko-fi");
        assert.equal(links[1].getAttribute("href"), KOFI_SUPPORT_URL);

        // Recording the 7th active day without the 20th play stays hidden
        await recordSupportPromptActiveDay({ date: new Date(2026, 11, 7) });
        assert.equal(banner.hidden, true);

        // Recording the 20th play reveals the banner after the configured delay
        await recordSupportPromptPlayback({
            date: new Date(2026, 11, 7),
            delayMs: 5,
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(banner.hidden, false);

        // Dismiss button hides immediately and persists dismissed state
        banner.querySelector(".bcampx-support-prompt-close").click();
        assert.equal(banner.hidden, true);
        await new Promise((resolve) => setTimeout(resolve, 15));
        assert.equal(memory.store.get(SUPPORT_PROMPT_KEY).status, "dismissed");

        // Subsequent playbacks never re-open a dismissed prompt
        const writesBefore = memory.getSetCalls();
        await recordSupportPromptPlayback({
            date: new Date(2026, 11, 8),
            delayMs: 5,
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(banner.hidden, true);
        assert.equal(memory.getSetCalls(), writesBefore);
    });
});

test("support prompt hides on cross-tab resolution and completes from Credit tab links", async () => {
    await withDom(async (win) => {
        const memory = createMemoryHost({
            [SUPPORT_PROMPT_KEY]: {
                activeDays: SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
                lastActiveDay: "2026-12-07",
                playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT,
                status: "pending",
                resolvedAt: 0,
            },
        });
        globalThis.__BCAMPX_HOST__ = memory.host;

        const shell = win.document.createElement("section");
        shell.hidden = false;
        const banner = createSupportPromptBanner();
        shell.append(banner);
        const settingsRefs = createPlayerSettingsMenu();
        win.document.body.append(shell, settingsRefs.settingsMenu);
        STATE.playerUi = { shell, supportPrompt: banner };
        subscribeToSupportPromptChanges();

        await recordSupportPromptPlayback({
            date: new Date(2026, 11, 7),
            delayMs: 5,
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(banner.hidden, false);

        // Cross-tab update immediately hides the banner
        memory.emitRemote(SUPPORT_PROMPT_KEY, {
            activeDays: SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
            lastActiveDay: "2026-12-07",
            playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT,
            status: "dismissed",
            resolvedAt: Date.now(),
        });
        assert.equal(banner.hidden, true);

        // Reset to pending and verify Credit tab Ko-fi link marks prompt completed
        memory.store.set(SUPPORT_PROMPT_KEY, {
            activeDays: SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
            lastActiveDay: "2026-12-07",
            playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT,
            status: "pending",
            resolvedAt: 0,
        });
        const kofiLink = Array.from(
            settingsRefs.settingsPanels.credit.querySelectorAll("a"),
        ).find((anchor) => anchor.getAttribute("href") === KOFI_SUPPORT_URL);
        assert.ok(kofiLink);
        kofiLink.click();
        await new Promise((resolve) => setTimeout(resolve, 15));
        assert.equal(memory.store.get(SUPPORT_PROMPT_KEY).status, "completed");

        // Direct helper stays idempotent
        await markSupportPromptCompleted();
        assert.equal(memory.store.get(SUPPORT_PROMPT_KEY).status, "completed");
    });
});

test("support prompt still appears when playback fires before player shell mounts on next frame", async () => {
    await withDom(async (win) => {
        const memory = createMemoryHost({
            [SUPPORT_PROMPT_KEY]: {
                activeDays: SUPPORT_PROMPT_MIN_ACTIVE_DAYS,
                lastActiveDay: "2026-12-07",
                playCount: SUPPORT_PROMPT_MIN_PLAY_COUNT,
                status: "pending",
                resolvedAt: 0,
            },
        });
        globalThis.__BCAMPX_HOST__ = memory.host;
        STATE.playerUi = null;

        // First playback happens before requestAnimationFrame mounts the shell
        await recordSupportPromptPlayback({
            date: new Date(2026, 11, 7),
            delayMs: 25,
            incrementPlay: true,
        });

        // Next frame mounts the shell and reveals it
        const shell = win.document.createElement("section");
        shell.hidden = false;
        const banner = createSupportPromptBanner();
        shell.append(banner);
        win.document.body.append(shell);
        STATE.playerUi = { shell, supportPrompt: banner };
        assert.equal(banner.hidden, true);

        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.equal(banner.hidden, false);
    });
});
