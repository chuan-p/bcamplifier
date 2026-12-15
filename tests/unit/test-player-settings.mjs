import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
    PLAYER_ADAPTIVE_MAX_HEIGHT,
    PLAYER_ADAPTIVE_MAX_WIDTH,
    normalizePlayerAppearance,
    resolveEffectivePlayerStyle,
} from "../../src/utils/player-appearance.js";
import {
    DEFAULT_KEYBOARD_SHORTCUTS,
    areAllShortcutsDefault,
    assignShortcutCombo,
    clearShortcutSlot,
    createDefaultKeyboardShortcuts,
    detectShortcutPlatform,
    eventToShortcutCombo,
    formatShortcutCombo,
    getPrimaryShortcutLabel,
    getShortcutCaptureHint,
    getShortcutRestrictionReason,
    isActionShortcutsDefault,
    normalizeKeyboardShortcuts,
    normalizeShortcutCombo,
    resetActionShortcuts,
    serializeKeyboardShortcutOverrides,
} from "../../src/utils/shortcuts.js";

test("player appearance normalization and adaptive resolution", () => {
    assert.equal(normalizePlayerAppearance("compact"), "compact");
    assert.equal(normalizePlayerAppearance("CLASSIC"), "classic");
    assert.equal(normalizePlayerAppearance("auto"), "auto");
    assert.equal(normalizePlayerAppearance("invalid"), "auto");
    assert.equal(normalizePlayerAppearance(null), "auto");

    assert.equal(
        resolveEffectivePlayerStyle("compact", { width: 1920, height: 1080 }),
        "compact",
    );
    assert.equal(
        resolveEffectivePlayerStyle("classic", { width: 640, height: 500 }),
        "classic",
    );
    // Spacious desktop -> classic
    assert.equal(
        resolveEffectivePlayerStyle("auto", {
            width: PLAYER_ADAPTIVE_MAX_WIDTH + 100,
            height: PLAYER_ADAPTIVE_MAX_HEIGHT + 100,
        }),
        "classic",
    );
    // Narrow window -> compact
    assert.equal(
        resolveEffectivePlayerStyle("auto", {
            width: PLAYER_ADAPTIVE_MAX_WIDTH,
            height: 1000,
        }),
        "compact",
    );
    // Short window -> compact
    assert.equal(
        resolveEffectivePlayerStyle("auto", {
            width: 1440,
            height: PLAYER_ADAPTIVE_MAX_HEIGHT,
        }),
        "compact",
    );
});

test("shortcut combo normalization, event conversion, and formatting", () => {
    assert.equal(normalizeShortcutCombo("Space"), "Space");
    assert.equal(normalizeShortcutCombo(" "), "Space");
    assert.equal(normalizeShortcutCombo("Shift+J"), "Shift+j");
    assert.equal(normalizeShortcutCombo("ctrl+alt+shift+ArrowRight"), "Ctrl+Alt+Shift+ArrowRight");
    assert.equal(normalizeShortcutCombo("<"), "Shift+,");
    assert.equal(normalizeShortcutCombo(">"), "Shift+.");
    assert.equal(normalizeShortcutCombo("Escape"), "");
    assert.equal(normalizeShortcutCombo("Shift"), "");

    assert.equal(eventToShortcutCombo({ key: " ", code: "Space" }), "Space");
    assert.equal(eventToShortcutCombo({ key: "J", shiftKey: true }), "Shift+j");
    assert.equal(
        eventToShortcutCombo({ key: "，", code: "Comma" }),
        ",",
    );
    assert.equal(
        eventToShortcutCombo({ key: "<", code: "Comma", shiftKey: true }),
        "Shift+,",
    );
    assert.equal(
        eventToShortcutCombo({ key: "∆", code: "KeyJ", altKey: true }),
        "Alt+j",
    );
    assert.equal(
        eventToShortcutCombo({ key: "≤", code: "Comma", altKey: true }),
        "Alt+,",
    );
    // French AZERTY places 'm' at physical Semicolon; key must win over code
    assert.equal(
        eventToShortcutCombo({ key: "m", code: "Semicolon" }),
        "m",
    );
    // German QWERTZ places 'ü' at physical BracketLeft; must not misfire as '['
    assert.equal(
        eventToShortcutCombo({ key: "ü", code: "BracketLeft" }),
        "",
    );
    // Numpad '+' normalizes identically on capture and trigger
    assert.equal(
        eventToShortcutCombo({ key: "+", code: "NumpadAdd" }),
        "Shift+=",
    );
    assert.equal(
        eventToShortcutCombo({ key: "+", code: "NumpadAdd", ctrlKey: true }),
        "Ctrl+Shift+=",
    );
    assert.equal(eventToShortcutCombo({ key: "Shift", shiftKey: true }), "");

    // High-risk and browser-reserved shortcuts are rejected
    for (const blocked of [
        "Tab",
        "Shift+Tab",
        "F5",
        "F11",
        "F12",
        "Ctrl+w",
        "Meta+w",
        "Ctrl+r",
        "Meta+r",
        "Ctrl+t",
        "Meta+l",
        "Ctrl+Shift+i",
        "Alt+F4",
        "Alt+ArrowLeft",
        "Meta+[",
    ]) {
        assert.ok(
            getShortcutRestrictionReason(blocked),
            `expected ${blocked} to be restricted`,
        );
        const res = assignShortcutCombo(
            createDefaultKeyboardShortcuts(),
            "next-track",
            0,
            blocked,
        );
        assert.equal(res.changed, false);
        assert.ok(res.reason);
    }
    assert.equal(getShortcutRestrictionReason("Alt+m"), "");
    assert.equal(getShortcutRestrictionReason("Ctrl+Alt+Shift+ArrowRight"), "");

    assert.equal(formatShortcutCombo("Space"), "Space");
    assert.equal(formatShortcutCombo("j"), "J");
    assert.equal(formatShortcutCombo("Shift+j", { platform: "other" }), "Shift + J");
    assert.equal(formatShortcutCombo("ArrowRight"), "→");
    assert.equal(
        getPrimaryShortcutLabel(DEFAULT_KEYBOARD_SHORTCUTS, "next-release", {
            platform: "other",
        }),
        "Shift + J",
    );

    // OS-aware modifier display and capture hints
    assert.equal(detectShortcutPlatform({ platform: "MacIntel" }), "mac");
    assert.equal(detectShortcutPlatform({ platform: "Win32" }), "windows");
    assert.equal(detectShortcutPlatform({ platform: "Linux x86_64" }), "other");
    assert.equal(
        formatShortcutCombo("Ctrl+Alt+Shift+Meta+j", { platform: "mac" }),
        "⌃ + ⌥ + ⇧ + ⌘ + J",
    );
    assert.equal(
        formatShortcutCombo("Meta+j", { platform: "windows" }),
        "Win + J",
    );
    assert.equal(
        formatShortcutCombo("Meta+j", { platform: "other" }),
        "Super + J",
    );
    assert.match(getShortcutCaptureHint({ platform: "mac" }), /⌘ Cmd.*⌥ Option/);
    assert.match(getShortcutCaptureHint({ platform: "windows" }), /Ctrl, Alt, Shift/);
    assert.match(
        getShortcutRestrictionReason("Meta+w", { platform: "mac" }),
        /^⌘ \+ W is reserved/i,
    );
});

test("shortcut assignment handles conflicts, clearing, and resetting", () => {
    const defaults = createDefaultKeyboardShortcuts();
    assert.equal(areAllShortcutsDefault(defaults), true);

    // Rebind next-track to 'k' -> displaces previous-track
    const reassigned = assignShortcutCombo(defaults, "next-track", 0, "k");
    assert.equal(reassigned.changed, true);
    assert.equal(reassigned.displacedAction.id, "previous-track");
    assert.deepEqual(reassigned.nextBindings["next-track"], ["k"]);
    assert.deepEqual(reassigned.nextBindings["previous-track"], []);
    assert.equal(isActionShortcutsDefault(reassigned.nextBindings, "next-track"), false);
    assert.equal(areAllShortcutsDefault(reassigned.nextBindings), false);

    // Resetting previous-track restores 'k' and clears conflict on next-track
    const restoredPrev = resetActionShortcuts(reassigned.nextBindings, "previous-track");
    assert.deepEqual(restoredPrev["previous-track"], ["k"]);
    assert.deepEqual(restoredPrev["next-track"], []);

    // Clearing slot 1 of next-release leaves only Shift+j
    const clearedAlt = clearShortcutSlot(defaults, "next-release", 1);
    assert.deepEqual(clearedAlt["next-release"], ["Shift+j"]);

    // Explicit empty array survives normalizeKeyboardShortcuts
    const normalized = normalizeKeyboardShortcuts({ "open-release": [] });
    assert.deepEqual(normalized["open-release"], []);
    assert.deepEqual(normalized["next-track"], ["j"]);
});

test("sparse shortcut override serialization stores only non-default bindings", () => {
    const defaults = createDefaultKeyboardShortcuts();
    assert.deepEqual(serializeKeyboardShortcutOverrides(defaults), {});

    const custom = { ...defaults, "next-track": ["n"] };
    assert.deepEqual(serializeKeyboardShortcutOverrides(custom), {
        "next-track": ["n"],
    });
});

test("settings popup dialog renders 4 tabs, handles appearance, shortcuts, and dismissal", async () => {
    const win = new Window({
        url: "https://bandcamp.com/test/feed",
        width: 1440,
        height: 1000,
    });
    const prevGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        Element: globalThis.Element,
        HTMLElement: globalThis.HTMLElement,
        Node: globalThis.Node,
        Event: globalThis.Event,
        KeyboardEvent: globalThis.KeyboardEvent,
    };

    Object.assign(globalThis, {
        window: win,
        document: win.document,
        Element: win.Element,
        HTMLElement: win.HTMLElement,
        Node: win.Node,
        Event: win.Event,
        KeyboardEvent: win.KeyboardEvent,
    });

    try {
        const { CONFIG, STATE } = await import("../../src/state.js");
        const {
            closePlayerSettingsMenu,
            createPlayerSettingsMenu,
            setupPlayerMenuDismissal,
            syncPlayerSettingsMenu,
            togglePlayerSettingsMenu,
        } = await import("../../src/features/player/player-settings.js");

        CONFIG.playerAppearance = "auto";
        CONFIG.enableKeyboardShortcuts = true;
        CONFIG.keyboardShortcuts = createDefaultKeyboardShortcuts();
        STATE.playerSettingsOpen = false;
        STATE.playerSettingsTab = "utility";

        let appearanceChanges = 0;
        let shortcutChanges = 0;

        const host = win.document.createElement("div");
        host.id = "bcampx-player-host";
        const settingsWrap = win.document.createElement("div");
        const settingsButton = win.document.createElement("button");
        settingsWrap.append(settingsButton);

        const created = createPlayerSettingsMenu({
            onAppearanceChange: () => {
                appearanceChanges += 1;
            },
            onShortcutsChange: () => {
                shortcutChanges += 1;
            },
        });

        host.append(settingsWrap, created.settingsMenu);
        win.document.body.append(host);

        STATE.playerHost = host;
        STATE.playerUi = {
            host,
            settingsWrap,
            settingsButton,
            settingsMenu: created.settingsMenu,
            settingsDialog: created.settingsDialog,
            settingsSaveErrorBanner: created.settingsSaveErrorBanner,
            settingsTabButtons: created.settingsTabButtons,
            settingsPanels: created.settingsPanels,
            trackRowActionsSettingInput: created.trackRowActionsSetting.input,
            autoFillPriceSettingInput: created.autoFillPriceSetting.input,
            continuousModeSettingInput: created.continuousModeSetting.input,
            collectionCountsSettingInput: created.collectionCountsSetting.input,
            tagSearchSettingInput: created.tagSearchSetting.input,
            tagSearchSettingDescription: created.tagSearchSetting.description,
            keyboardShortcutsSettingInput: created.keyboardShortcutsSetting.input,
            appearanceOptionCards: created.appearanceOptionCards,
            appearanceAdaptiveStatus: created.appearanceAdaptiveStatus,
            shortcutsList: created.shortcutsList,
            shortcutsStatusBanner: created.shortcutsStatusBanner,
            shortcutsResetAllButton: created.shortcutsResetAllButton,
            shortcutRowRefs: created.shortcutRowRefs,
        };

        setupPlayerMenuDismissal();
        syncPlayerSettingsMenu();

        // Utility rows stay intact with Tag search as the last .bcampx-player-settings-row
        const utilityRows = Array.from(
            host.querySelectorAll(".bcampx-player-settings-row"),
        );
        assert.equal(utilityRows.length, 5);
        assert.match(
            utilityRows[utilityRows.length - 1].textContent,
            /Tag search/i,
        );

        // Open popup
        assert.equal(created.settingsMenu.hidden, true);
        togglePlayerSettingsMenu();
        assert.equal(STATE.playerSettingsOpen, true);
        assert.equal(created.settingsMenu.hidden, false);

        // Switch to Appearance tab via ArrowDown on tablist
        const nav = created.settingsDialog.querySelector('[role="tablist"]');
        nav.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "ArrowDown",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.equal(created.settingsPanels.appearance.hidden, false);
        assert.equal(created.settingsPanels.utility.hidden, true);
        assert.match(
            created.appearanceAdaptiveStatus.textContent,
            /Classic/i,
        );

        // Focus trap treats a radio group as a single Tab stop: Tabbing off
        // the checked Adaptive radio must wrap back to Close instead of escaping
        const adaptiveRadio = created.appearanceOptionCards.auto.radio;
        const closeButton = created.settingsDialog.querySelector(".bcampx-settings-close");
        adaptiveRadio.focus();
        const tabEvent = new win.KeyboardEvent("keydown", {
            key: "Tab",
            bubbles: true,
            cancelable: true,
        });
        win.document.dispatchEvent(tabEvent);
        assert.equal(tabEvent.defaultPrevented, true);
        assert.equal(win.document.activeElement, closeButton);

        created.appearanceOptionCards.compact.radio.checked = true;
        created.appearanceOptionCards.compact.radio.dispatchEvent(
            new win.Event("change", { bubbles: true }),
        );
        assert.equal(CONFIG.playerAppearance, "compact");
        assert.equal(appearanceChanges, 1);

        // Switch to Shortcuts tab, capture a custom shortcut, and test Esc cancellation
        created.settingsTabButtons.shortcuts.click();
        assert.equal(created.settingsPanels.shortcuts.hidden, false);

        const nextTrackRow = created.shortcutRowRefs.get("next-track");
        const nextTrackKeyBtn = nextTrackRow.controls.querySelector(
            ".bcampx-settings-key-button",
        );
        nextTrackKeyBtn.click();
        assert.match(
            nextTrackRow.controls.textContent,
            /Press key/i,
        );

        // Pressing Escape cancels capture without closing modal
        win.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.equal(STATE.playerSettingsOpen, true);
        assert.equal(CONFIG.keyboardShortcuts["next-track"][0], "j");

        // Attempting to bind a reserved key (Tab / Meta+w) is rejected with warning
        nextTrackRow.controls
            .querySelector(".bcampx-settings-key-button")
            .click();
        win.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "Tab",
                code: "Tab",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.deepEqual(CONFIG.keyboardShortcuts["next-track"], ["j"]);
        assert.equal(created.shortcutsStatusBanner.hidden, false);
        assert.equal(created.shortcutsStatusBanner.dataset.tone, "warn");
        assert.match(created.shortcutsStatusBanner.textContent, /reserved/i);

        // Capture a real key ('n')
        nextTrackRow.controls
            .querySelector(".bcampx-settings-key-button")
            .click();
        win.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "n",
                code: "KeyN",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.deepEqual(CONFIG.keyboardShortcuts["next-track"], ["n"]);
        assert.equal(shortcutChanges, 1);

        // Disabling keyboard shortcuts disables key buttons and prevents capture
        created.keyboardShortcutsSetting.input.checked = false;
        created.keyboardShortcutsSetting.input.dispatchEvent(
            new win.Event("change", { bubbles: true }),
        );
        assert.equal(CONFIG.enableKeyboardShortcuts, false);
        const disabledKeyBtn = nextTrackRow.controls.querySelector(
            ".bcampx-settings-key-button",
        );
        assert.equal(disabledKeyBtn.disabled, true);
        assert.equal(created.shortcutsResetAllButton.disabled, true);
        created.keyboardShortcutsSetting.input.checked = true;
        created.keyboardShortcutsSetting.input.dispatchEvent(
            new win.Event("change", { bubbles: true }),
        );
        assert.equal(CONFIG.enableKeyboardShortcuts, true);

        // Reset all restores defaults
        created.shortcutsResetAllButton.click();
        assert.deepEqual(CONFIG.keyboardShortcuts["next-track"], ["j"]);
        assert.equal(shortcutChanges, 4);

        // Switch to Credit tab
        created.settingsTabButtons.credit.click();
        assert.equal(created.settingsPanels.credit.hidden, false);
        assert.match(created.settingsPanels.credit.textContent, /@chuan_p/);
        assert.match(created.settingsPanels.credit.textContent, /Bandcamplifier/);

        // Storage failure during settings write surfaces save-error alert banner
        const prevHost = globalThis.__BCAMPX_HOST__;
        globalThis.__BCAMPX_HOST__ = {
            kind: "webextension",
            storageSet: () =>
                Promise.reject(new Error("QUOTA_BYTES quota exceeded")),
        };
        created.appearanceOptionCards.classic.radio.checked = true;
        created.appearanceOptionCards.classic.radio.dispatchEvent(
            new win.Event("change", { bubbles: true }),
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(created.settingsSaveErrorBanner.hidden, false);
        assert.match(
            created.settingsSaveErrorBanner.textContent,
            /storage is full/i,
        );

        // Clear cache clears cache entries and dismisses save-error banner
        let clearCacheCalls = 0;
        globalThis.__BCAMPX_HOST__ = {
            kind: "webextension",
            storageClearCache: async () => {
                clearCacheCalls += 1;
                return { removedCount: 42 };
            },
        };
        created.settingsTabButtons.utility.click();
        created.clearCacheButton.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(clearCacheCalls, 1);
        assert.equal(created.settingsSaveErrorBanner.hidden, true);
        assert.match(
            created.clearCacheDescription.textContent,
            /Cleared 42 cached entries/i,
        );
        globalThis.__BCAMPX_HOST__ = prevHost;

        // Escape closes modal when not capturing
        win.document.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.equal(STATE.playerSettingsOpen, false);
        assert.equal(created.settingsMenu.hidden, true);

        closePlayerSettingsMenu();
        STATE.playerUi = null;
        STATE.playerHost = null;

        // Standalone settings mode: clean canvas, backdrop/Escape stay open, close button closes tab
        win.document.documentElement.setAttribute(
            "data-bcampx-standalone-settings",
            "true",
        );
        let closedTab = 0;
        const savedHost = globalThis.__BCAMPX_HOST__;
        globalThis.__BCAMPX_HOST__ = {
            kind: "webextension",
            closeCurrentTab: () => {
                closedTab += 1;
            },
        };
        const { openStandalonePlayerSettingsMenu } = await import(
            "../../src/features/player/player-settings.js"
        );
        const standaloneCreated = createPlayerSettingsMenu();
        const standaloneHost = win.document.createElement("div");
        const standaloneWrap = win.document.createElement("div");
        const standaloneBtn = win.document.createElement("button");
        standaloneWrap.append(standaloneBtn);
        standaloneHost.append(standaloneWrap, standaloneCreated.settingsMenu);
        win.document.body.append(standaloneHost);

        STATE.playerHost = standaloneHost;
        STATE.playerUi = {
            host: standaloneHost,
            settingsWrap: standaloneWrap,
            settingsButton: standaloneBtn,
            settingsMenu: standaloneCreated.settingsMenu,
            settingsDialog: standaloneCreated.settingsDialog,
            settingsSaveErrorBanner: standaloneCreated.settingsSaveErrorBanner,
            settingsTabButtons: standaloneCreated.settingsTabButtons,
            settingsPanels: standaloneCreated.settingsPanels,
            trackRowActionsSettingInput: standaloneCreated.trackRowActionsSetting.input,
            autoFillPriceSettingInput: standaloneCreated.autoFillPriceSetting.input,
            continuousModeSettingInput: standaloneCreated.continuousModeSetting.input,
            collectionCountsSettingInput: standaloneCreated.collectionCountsSetting.input,
            tagSearchSettingInput: standaloneCreated.tagSearchSetting.input,
            tagSearchSettingDescription: standaloneCreated.tagSearchSetting.description,
            keyboardShortcutsSettingInput: standaloneCreated.keyboardShortcutsSetting.input,
            appearanceOptionCards: standaloneCreated.appearanceOptionCards,
            appearanceAdaptiveStatus: standaloneCreated.appearanceAdaptiveStatus,
            shortcutsList: standaloneCreated.shortcutsList,
            shortcutsStatusBanner: standaloneCreated.shortcutsStatusBanner,
            shortcutsResetAllButton: standaloneCreated.shortcutsResetAllButton,
            shortcutRowRefs: standaloneCreated.shortcutRowRefs,
        };

        assert.equal(
            standaloneCreated.settingsMenu.classList.contains("is-standalone"),
            true,
        );
        openStandalonePlayerSettingsMenu();
        assert.equal(STATE.playerSettingsOpen, true);
        assert.equal(standaloneCreated.settingsMenu.hidden, false);

        // Backdrop click and Escape do not dismiss standalone settings
        standaloneCreated.settingsMenu.click();
        win.document.dispatchEvent(
            new win.KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
            }),
        );
        assert.equal(STATE.playerSettingsOpen, true);
        assert.equal(closedTab, 0);

        // Close button delegates to closeCurrentTab
        standaloneCreated.settingsDialog
            .querySelector(".bcampx-settings-close")
            .click();
        assert.equal(closedTab, 1);

        globalThis.__BCAMPX_HOST__ = savedHost;
        win.document.documentElement.removeAttribute(
            "data-bcampx-standalone-settings",
        );
        STATE.playerSettingsOpen = false;
        STATE.playerUi = null;
        STATE.playerHost = null;
    } finally {
        Object.assign(globalThis, prevGlobals);
        win.close();
    }
});
