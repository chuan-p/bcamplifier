import { applyTagSearchSetting, getTagIndexProgress } from "../../data/tag-index.js";
import { refreshArtistMusicCollectionCounts } from "../feed/artist-music-feed.js";
import { refreshRenderedTrackActionButtons } from "../release/track-actions.js";
import { APP_ICON_DATA_URL, CONFIG, SCRIPT_VERSION, STATE } from "../../state.js";
import { createPlayerIcon } from "../../ui/player-icons.js";
import {
    el,
    setAttributeIfChanged,
    setBooleanPropertyIfChanged,
    setTextContentIfChanged,
} from "../../utils/dom.js";
import { getExternalHostApi } from "../../utils/host-bridge.js";
import { describeHostError } from "../../utils/host-errors.js";
import { persistUserSettings } from "../../utils/page.js";
import { KOFI_SUPPORT_URL, resolveReviewLink } from "../../utils/support-links.js";
import { hideSupportPromptBanner, markSupportPromptCompleted } from "./support-prompt.js";
import {
    PLAYER_ADAPTIVE_MAX_HEIGHT,
    PLAYER_ADAPTIVE_MAX_WIDTH,
    normalizePlayerAppearance,
    resolveEffectivePlayerStyle,
} from "../../utils/player-appearance.js";
import {
    SHORTCUT_ACTIONS,
    SHORTCUT_GROUPS,
    areAllShortcutsDefault,
    assignShortcutCombo,
    clearShortcutSlot,
    createDefaultKeyboardShortcuts,
    eventToShortcutCombo,
    formatShortcutCombo,
    getShortcutCaptureHint,
    isActionShortcutsDefault,
    normalizeKeyboardShortcuts,
    resetActionShortcuts,
} from "../../utils/shortcuts.js";
import { clearCachedStorageData } from "../../utils/storage.js";

const SETTINGS_TABS = [
    { id: "utility", label: "Utility", icon: "utility" },
    { id: "appearance", label: "Appearance", icon: "appearance" },
    { id: "shortcuts", label: "Shortcuts", icon: "keyboard" },
    { id: "credit", label: "Credit", icon: "credit" },
];

const APPEARANCE_OPTIONS = [
    {
        id: "auto",
        title: "Adaptive",
        description: `Classic on wide windows, Compact on smaller windows (≤${PLAYER_ADAPTIVE_MAX_WIDTH}×${PLAYER_ADAPTIVE_MAX_HEIGHT}).`,
    },
    {
        id: "compact",
        title: "Compact",
        description: "Slim two-row bar with track info inline.",
    },
    {
        id: "classic",
        title: "Classic",
        description: "Original three-row player with Now Playing header.",
    },
];

const CREDIT_LINKS = [
    { label: "Instagram", meta: "@chuan_p", href: "https://www.instagram.com/chuan_p/" },
    { label: "GitHub", meta: "chuan-p/bcamplifier", href: "https://github.com/chuan-p/bcamplifier" },
    { label: "Support on Ko-fi", meta: "ko-fi.com/chuan_p", href: KOFI_SUPPORT_URL, resolvesSupportPrompt: true },
];

const settingsRuntime = {
    dismissalBound: false,
    captureTarget: null,
    shortcutStatus: "",
    shortcutStatusTone: "muted",
    saveError: "",
    previousFocus: null,
    onShortcutsChange: null,
    onAppearanceChange: null,
};

function isStandaloneSettingsPage() {
    return Boolean(
        typeof document !== "undefined" &&
            document.documentElement &&
            document.documentElement.getAttribute("data-bcampx-standalone-settings") === "true",
    );
}

function closeStandaloneSettingsTab() {
    const host = getExternalHostApi();
    if (host && typeof host.closeCurrentTab === "function") {
        void host.closeCurrentTab();
        return;
    }
    if (typeof window !== "undefined" && typeof window.close === "function") {
        window.close();
    }
}

function focusElementSafely(element) {
    if (!element || typeof element.focus !== "function") {
        return;
    }
    try {
        element.focus({ preventScroll: true });
    } catch (_error) {
        try {
            element.focus();
        } catch (_ignored) {}
    }
}

function getCurrentFocusedElement() {
    const shadowRoot = STATE.playerUi && STATE.playerUi.shadowRoot;
    if (shadowRoot && shadowRoot.activeElement) {
        return shadowRoot.activeElement;
    }
    return typeof document !== "undefined" ? document.activeElement : null;
}

function capturePreviousFocus() {
    const active = getCurrentFocusedElement();
    const dialog = STATE.playerUi && STATE.playerUi.settingsDialog;
    if (active && dialog && typeof dialog.contains === "function" && dialog.contains(active)) {
        return;
    }
    settingsRuntime.previousFocus = active || null;
}

function focusSettingsDialog() {
    const ui = STATE.playerUi;
    if (!ui || !ui.settingsDialog) {
        return;
    }
    const activeTab = SETTINGS_TABS.some((tab) => tab.id === STATE.playerSettingsTab)
        ? STATE.playerSettingsTab
        : "utility";
    focusElementSafely(
        (ui.settingsTabButtons && ui.settingsTabButtons[activeTab]) || ui.settingsDialog,
    );
}

function restorePreviousFocus() {
    const previous = settingsRuntime.previousFocus;
    settingsRuntime.previousFocus = null;
    if (previous && previous.isConnected && typeof previous.focus === "function") {
        focusElementSafely(previous);
        return;
    }
    const ui = STATE.playerUi;
    if (ui && ui.settingsButton && ui.shell && !ui.shell.hidden && ui.settingsButton.isConnected) {
        focusElementSafely(ui.settingsButton);
    }
}

function isFocusableElementVisible(element, boundary) {
    let current = element;
    while (current && current !== boundary) {
        if (current.hidden) {
            return false;
        }
        current = current.parentElement;
    }
    return true;
}

function getFocusableSettingsElements(dialog) {
    if (!dialog || typeof dialog.querySelectorAll !== "function") {
        return [];
    }

    const candidates = Array.from(
        dialog.querySelectorAll(
            'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
    ).filter(
        (node) =>
            node && !node.disabled && node.tabIndex >= 0 && isFocusableElementVisible(node, dialog),
    );

    const checkedRadioByName = new Map();
    candidates.forEach((node) => {
        if (node.tagName === "INPUT" && node.type === "radio" && node.name && node.checked) {
            checkedRadioByName.set(node.name, node);
        }
    });

    const seenUncheckedGroups = new Set();
    return candidates.filter((node) => {
        if (node.tagName !== "INPUT" || node.type !== "radio" || !node.name) {
            return true;
        }
        const checked = checkedRadioByName.get(node.name);
        if (checked) {
            return node === checked;
        }
        if (seenUncheckedGroups.has(node.name)) {
            return false;
        }
        seenUncheckedGroups.add(node.name);
        return true;
    });
}

function syncSettingsSaveErrorBanner() {
    const banner = STATE.playerUi && STATE.playerUi.settingsSaveErrorBanner;
    if (!banner) {
        return;
    }
    const message = settingsRuntime.saveError;
    setTextContentIfChanged(banner, message);
    setBooleanPropertyIfChanged(banner, "hidden", !message);
}

async function persistSettingsWithFeedback() {
    const saved = await persistUserSettings();
    if (saved) {
        if (settingsRuntime.saveError) {
            settingsRuntime.saveError = "";
            syncSettingsSaveErrorBanner();
        }
        return true;
    }

    const rawError =
        typeof document !== "undefined" && document.documentElement
            ? document.documentElement.getAttribute("data-bcampx-storage-error") || ""
            : "";
    settingsRuntime.saveError =
        describeHostError(rawError) ||
        "Could not save settings. Storage may be full or the extension was reloaded — refresh this Bandcamp tab and try again.";
    syncSettingsSaveErrorBanner();
    return false;
}

export function setupPlayerMenuDismissal() {
    if (settingsRuntime.dismissalBound) {
        return;
    }
    settingsRuntime.dismissalBound = true;
    document.addEventListener("click", handleDocumentPlayerUiClick, true);
    document.addEventListener("keydown", handleDocumentPlayerUiKeydown, true);
    window.addEventListener("keydown", handleShortcutCaptureKeydown, true);
}

function handleDocumentPlayerUiClick(event) {
    if (!STATE.playerSettingsOpen) {
        return;
    }
    if (!STATE.playerHost || !document.contains(STATE.playerHost)) {
        closePlayerSettingsMenu();
        return;
    }

    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (
        settingsRuntime.captureTarget &&
        !path.some((node) => node && node.classList && node.classList.contains("bcampx-settings-key-button"))
    ) {
        stopShortcutCapture();
    }

    const ui = STATE.playerUi;
    const inside =
        ui &&
        ((ui.settingsWrap && path.includes(ui.settingsWrap)) ||
            (ui.settingsButton && path.includes(ui.settingsButton)) ||
            (ui.settingsDialog && path.includes(ui.settingsDialog)));
    if (isStandaloneSettingsPage() || inside) {
        return;
    }

    closePlayerSettingsMenu();
}

function handleDocumentPlayerUiKeydown(event) {
    if (!STATE.playerSettingsOpen || settingsRuntime.captureTarget) {
        return;
    }

    if (event.key === "Tab" && !isStandaloneSettingsPage()) {
        const focusables = getFocusableSettingsElements(
            STATE.playerUi && STATE.playerUi.settingsDialog,
        );
        if (!focusables.length) {
            event.preventDefault();
            return;
        }
        const currentIndex = focusables.indexOf(getCurrentFocusedElement());
        if (event.shiftKey) {
            if (currentIndex <= 0) {
                event.preventDefault();
                focusElementSafely(focusables[focusables.length - 1]);
            }
        } else if (currentIndex < 0 || currentIndex >= focusables.length - 1) {
            event.preventDefault();
            focusElementSafely(focusables[0]);
        }
        return;
    }

    if (isStandaloneSettingsPage() || event.key !== "Escape") {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    closePlayerSettingsMenu();
}

function handleShortcutCaptureKeydown(event) {
    const capture = settingsRuntime.captureTarget;
    if (!capture || !STATE.playerSettingsOpen) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
    }

    if (event.key === "Escape") {
        stopShortcutCapture("Shortcut editing cancelled.");
        return;
    }

    const combo = eventToShortcutCombo(event);
    if (!combo) {
        return;
    }

    const descriptor = SHORTCUT_ACTIONS.find((item) => item.id === capture.actionId);
    const result = assignShortcutCombo(
        CONFIG.keyboardShortcuts,
        capture.actionId,
        capture.slotIndex,
        combo,
    );
    if (!result.changed) {
        stopShortcutCapture(result.reason || "That key cannot be assigned as a shortcut.", "warn");
        return;
    }

    CONFIG.keyboardShortcuts = result.nextBindings;
    const formatted = formatShortcutCombo(combo);
    const actionLabel = descriptor ? descriptor.label : capture.actionId;
    stopShortcutCapture(
        result.displacedAction
            ? `Bound ${formatted} to ${actionLabel} (cleared from ${result.displacedAction.label}).`
            : `Updated ${actionLabel} to ${formatted}.`,
        "info",
    );
    notifyShortcutsChanged();
}

function notifyShortcutsChanged() {
    if (typeof settingsRuntime.onShortcutsChange === "function") {
        settingsRuntime.onShortcutsChange();
    }
    void persistSettingsWithFeedback();
}

function startShortcutCapture(actionId, slotIndex) {
    settingsRuntime.captureTarget = { actionId, slotIndex };
    settingsRuntime.shortcutStatus = getShortcutCaptureHint();
    settingsRuntime.shortcutStatusTone = "active";
    syncShortcutSettingsView();
}

function stopShortcutCapture(statusMessage = "", tone = "muted") {
    settingsRuntime.captureTarget = null;
    if (statusMessage) {
        settingsRuntime.shortcutStatus = statusMessage;
        settingsRuntime.shortcutStatusTone = tone;
    } else if (settingsRuntime.shortcutStatusTone === "active") {
        settingsRuntime.shortcutStatus = "";
        settingsRuntime.shortcutStatusTone = "muted";
    }
    syncShortcutSettingsView();
}

function resetOpenBannerState() {
    settingsRuntime.shortcutStatus = "";
    settingsRuntime.shortcutStatusTone = "muted";
    settingsRuntime.saveError = "";
    hideSupportPromptBanner();
}

export function togglePlayerSettingsMenu(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }

    const opening = !STATE.playerSettingsOpen;
    if (opening) {
        capturePreviousFocus();
    }
    STATE.playerSettingsOpen = opening;
    if (!STATE.playerSettingsOpen) {
        stopShortcutCapture();
    } else {
        resetOpenBannerState();
    }
    syncPlayerSettingsMenu();
    if (STATE.playerSettingsOpen) {
        focusSettingsDialog();
    } else {
        restorePreviousFocus();
    }
}

export function openStandalonePlayerSettingsMenu() {
    STATE.playerSettingsOpen = true;
    resetOpenBannerState();
    syncPlayerSettingsMenu();
    focusSettingsDialog();
}

export function closePlayerSettingsMenu() {
    if (isStandaloneSettingsPage()) {
        stopShortcutCapture();
        closeStandaloneSettingsTab();
        return;
    }
    if (!STATE.playerSettingsOpen) {
        return;
    }

    STATE.playerSettingsOpen = false;
    stopShortcutCapture();
    syncPlayerSettingsMenu();
    restorePreviousFocus();
}

function setActiveSettingsTab(tabId) {
    if (!SETTINGS_TABS.some((tab) => tab.id === tabId) || STATE.playerSettingsTab === tabId) {
        return;
    }
    STATE.playerSettingsTab = tabId;
    stopShortcutCapture();
    syncPlayerSettingsMenu();
}

export function syncPlayerSettingsMenu() {
    const ui = STATE.playerUi;
    if (!ui || !ui.settingsButton || !ui.settingsMenu) {
        return;
    }

    const open = !!STATE.playerSettingsOpen;
    setAttributeIfChanged(ui.settingsButton, "aria-expanded", open ? "true" : "false");
    setAttributeIfChanged(ui.settingsButton, "aria-label", open ? "Close settings" : "Open settings");
    setBooleanPropertyIfChanged(ui.settingsMenu, "hidden", !open);

    const activeTab = SETTINGS_TABS.some((tab) => tab.id === STATE.playerSettingsTab)
        ? STATE.playerSettingsTab
        : "utility";

    if (ui.settingsTabButtons) {
        Object.entries(ui.settingsTabButtons).forEach(([tabId, button]) => {
            const isActive = tabId === activeTab;
            button.classList.toggle("is-active", isActive);
            setAttributeIfChanged(button, "aria-selected", isActive ? "true" : "false");
            button.tabIndex = isActive ? 0 : -1;
        });
    }

    if (ui.settingsPanels) {
        Object.entries(ui.settingsPanels).forEach(([tabId, panel]) => {
            setBooleanPropertyIfChanged(panel, "hidden", tabId !== activeTab);
        });
    }

    const checkboxMap = [
        [ui.trackRowActionsSettingInput, CONFIG.enableTrackRowActions],
        [ui.autoFillPriceSettingInput, CONFIG.autoFillMinimumPrice],
        [ui.continuousModeSettingInput, CONFIG.continuousMode],
        [ui.collectionCountsSettingInput, CONFIG.showCollectionCounts],
        [ui.tagSearchSettingInput, CONFIG.enableTagSearch],
        [ui.keyboardShortcutsSettingInput, CONFIG.enableKeyboardShortcuts],
    ];
    for (const [input, value] of checkboxMap) {
        setBooleanPropertyIfChanged(input, "checked", !!value);
    }

    refreshTagSearchSettingProgress();
    syncSettingsSaveErrorBanner();
    if (activeTab === "appearance") {
        syncAppearanceSettingsView();
    } else if (activeTab === "shortcuts") {
        syncShortcutSettingsView();
    }
}

export function refreshSettingsViewportState() {
    syncAppearanceSettingsView();
}

function syncAppearanceSettingsView() {
    const ui = STATE.playerUi;
    if (!ui || !ui.appearanceOptionCards) {
        return;
    }

    const currentMode = normalizePlayerAppearance(CONFIG.playerAppearance);
    Object.entries(ui.appearanceOptionCards).forEach(([modeId, entry]) => {
        const selected = modeId === currentMode;
        entry.card.classList.toggle("is-selected", selected);
        setBooleanPropertyIfChanged(entry.radio, "checked", selected);
    });

    if (ui.appearanceAdaptiveStatus) {
        const width = Math.round(Number(window.innerWidth) || 0);
        const height = Math.round(Number(window.innerHeight) || 0);
        const effective = resolveEffectivePlayerStyle("auto", { width, height });
        const sizeLabel = width > 0 && height > 0 ? ` (${width}×${height})` : "";
        setTextContentIfChanged(
            ui.appearanceAdaptiveStatus,
            `Active: ${effective === "compact" ? "Compact" : "Classic"}${sizeLabel}`,
        );
    }
}

function syncShortcutSettingsView() {
    const ui = STATE.playerUi;
    if (!ui || !ui.shortcutRowRefs) {
        return;
    }

    const bindings = normalizeKeyboardShortcuts(CONFIG.keyboardShortcuts);
    const enabled = !!CONFIG.enableKeyboardShortcuts;
    if (!enabled && settingsRuntime.captureTarget) {
        settingsRuntime.captureTarget = null;
        if (settingsRuntime.shortcutStatusTone === "active") {
            settingsRuntime.shortcutStatus = "";
            settingsRuntime.shortcutStatusTone = "muted";
        }
    }
    if (ui.shortcutsList) {
        ui.shortcutsList.classList.toggle("is-disabled", !enabled);
    }
    setBooleanPropertyIfChanged(
        ui.shortcutsResetAllButton,
        "disabled",
        !enabled || areAllShortcutsDefault(bindings),
    );
    if (ui.shortcutsStatusBanner) {
        const message = settingsRuntime.shortcutStatus;
        setTextContentIfChanged(ui.shortcutsStatusBanner, message);
        setBooleanPropertyIfChanged(ui.shortcutsStatusBanner, "hidden", !message);
        ui.shortcutsStatusBanner.dataset.tone = message ? settingsRuntime.shortcutStatusTone : "muted";
    }

    for (const descriptor of SHORTCUT_ACTIONS) {
        const rowRef = ui.shortcutRowRefs.get(descriptor.id);
        if (rowRef) {
            renderShortcutRowControls(rowRef, descriptor, bindings, enabled);
        }
    }
}

function renderShortcutRowControls(rowRef, descriptor, bindings, enabled = true) {
    const { controls, resetButton } = rowRef;
    const list = Array.isArray(bindings[descriptor.id]) ? bindings[descriptor.id] : [];
    const capture = enabled ? settingsRuntime.captureTarget : null;
    const slotCount = Math.max(descriptor.maxBindings, list.length, 1);

    controls.textContent = "";
    for (let slotIndex = 0; slotIndex < slotCount; slotIndex += 1) {
        const combo = list[slotIndex] || "";
        const isCapturing = Boolean(
            capture && capture.actionId === descriptor.id && capture.slotIndex === slotIndex,
        );

        const keyButton = el("button", {
            type: "button",
            className: `bcampx-settings-key-button${isCapturing ? " is-capturing" : ""}${!combo && !isCapturing ? " is-empty" : ""}`,
            disabled: !enabled,
            text: isCapturing
                ? "Press key…"
                : combo
                  ? formatShortcutCombo(combo)
                  : slotIndex === 0
                    ? "Unbound"
                    : "+ Alt",
            attrs: {
                "aria-label": isCapturing
                    ? `Listening for shortcut for ${descriptor.label}`
                    : `Edit shortcut for ${descriptor.label}`,
            },
            on: {
                click: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!CONFIG.enableKeyboardShortcuts) {
                        return;
                    }
                    if (isCapturing) {
                        stopShortcutCapture();
                    } else {
                        startShortcutCapture(descriptor.id, slotIndex);
                    }
                },
            },
        });

        const clearButton =
            combo && !isCapturing
                ? el(
                      "button",
                      {
                          type: "button",
                          className: "bcampx-settings-key-clear",
                          disabled: !enabled,
                          attrs: {
                              "aria-label": `Clear ${formatShortcutCombo(combo)} from ${descriptor.label}`,
                              title: "Clear shortcut",
                          },
                          on: {
                              click: (event) => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  if (!CONFIG.enableKeyboardShortcuts) {
                                      return;
                                  }
                                  CONFIG.keyboardShortcuts = clearShortcutSlot(
                                      CONFIG.keyboardShortcuts,
                                      descriptor.id,
                                      slotIndex,
                                  );
                                  stopShortcutCapture(`Cleared shortcut for ${descriptor.label}.`, "muted");
                                  notifyShortcutsChanged();
                              },
                          },
                      },
                      createPlayerIcon("close"),
                  )
                : null;

        controls.append(el("span", "bcampx-settings-key-slot", keyButton, clearButton));
    }

    if (resetButton) {
        setBooleanPropertyIfChanged(resetButton, "hidden", isActionShortcutsDefault(bindings, descriptor.id));
        setBooleanPropertyIfChanged(resetButton, "disabled", !enabled);
    }
}

function createToggleRow({ label, description = "", checked, onChange, rowClassName = "bcampx-player-settings-row" }) {
    const desc = description ? el("span", { className: "bcampx-player-settings-description", text: description }) : null;
    const input = el("input", {
        type: "checkbox",
        className: "bcampx-player-settings-checkbox",
        checked: !!checked,
        on: { change: onChange },
    });
    const row = el(
        "label",
        rowClassName,
        el("span", "bcampx-player-settings-copy", el("span", { className: "bcampx-player-settings-label", text: label }), desc),
        input,
    );
    return { row, input, description: desc };
}

function createBooleanSettingHandler(configKey, onAfterChange = null) {
    return (event) => {
        CONFIG[configKey] = !!(event && event.target && event.target.checked);
        syncPlayerSettingsMenu();
        if (typeof onAfterChange === "function") {
            onAfterChange();
        }
        void persistSettingsWithFeedback();
    };
}

function buildTagSearchSettingDescription() {
    const base = "Also search your collection and wishlist by cached tags.";
    const progress = typeof getTagIndexProgress === "function" ? getTagIndexProgress() : null;
    const items = Number(progress && progress.items) || 0;
    return items ? `${base} (${Number(progress && progress.tagged) || 0}/${items})` : base;
}

export function refreshTagSearchSettingProgress() {
    const node = STATE.playerUi && STATE.playerUi.tagSearchSettingDescription;
    if (node) {
        setTextContentIfChanged(node, buildTagSearchSettingDescription());
    }
}

function createPanel(id, titleText, rightAction, ...children) {
    return el(
        "div",
        {
            id: `bcampx-settings-panel-${id}`,
            className: "bcampx-settings-panel",
            hidden: id !== "utility",
            dataset: { settingsPanel: id },
            attrs: { role: "tabpanel", "aria-labelledby": `bcampx-settings-tab-${id}` },
        },
        el("div", "bcampx-settings-panel-header", el("h3", { className: "bcampx-settings-panel-title", text: titleText }), rightAction),
        ...children,
    );
}

function createAppearancePreview(modeId) {
    if (modeId === "compact") {
        return el(
            "div",
            { className: "bcampx-settings-preview bcampx-settings-preview--compact", attrs: { "aria-hidden": "true" } },
            el(
                "div",
                "bcampx-settings-preview-row",
                el("span", "bcampx-prev-pill"),
                el("span", "bcampx-prev-pill"),
                el("span", "bcampx-prev-meta", el("span", "bcampx-prev-line bcampx-prev-line--strong"), el("span", "bcampx-prev-line")),
                el("span", "bcampx-prev-dot"),
                el("span", "bcampx-prev-dot"),
            ),
            el("div", "bcampx-prev-audio"),
        );
    }

    if (modeId === "classic") {
        return el(
            "div",
            { className: "bcampx-settings-preview bcampx-settings-preview--classic", attrs: { "aria-hidden": "true" } },
            el(
                "div",
                "bcampx-settings-preview-row",
                el("span", "bcampx-prev-pill"),
                el("span", "bcampx-prev-pill"),
                el("span", "bcampx-prev-dot"),
                el("span", "bcampx-prev-dot"),
                el("span", "bcampx-prev-dot bcampx-prev-dot--end"),
            ),
            el(
                "div",
                "bcampx-settings-preview-meta-classic",
                el("span", "bcampx-prev-meta", el("span", "bcampx-prev-line bcampx-prev-line--eyebrow"), el("span", "bcampx-prev-line bcampx-prev-line--strong")),
                el("span", "bcampx-prev-line bcampx-prev-line--right"),
            ),
            el("div", "bcampx-prev-audio"),
        );
    }

    return el(
        "div",
        { className: "bcampx-settings-preview bcampx-settings-preview--auto", attrs: { "aria-hidden": "true" } },
        el(
            "div",
            "bcampx-settings-preview-adaptive",
            el(
                "div",
                "bcampx-settings-preview-mini",
                el("span", { className: "bcampx-prev-mini-label", text: "Wide" }),
                el("span", "bcampx-prev-bar"),
                el("span", "bcampx-prev-bar bcampx-prev-bar--mid"),
                el("span", "bcampx-prev-bar bcampx-prev-bar--audio"),
            ),
            el(
                "div",
                "bcampx-settings-preview-mini",
                el("span", { className: "bcampx-prev-mini-label", text: "Compact" }),
                el("span", "bcampx-prev-bar"),
                el("span", "bcampx-prev-bar bcampx-prev-bar--audio"),
            ),
        ),
    );
}

function buildUtilityPanel(onContinuousModeChange) {
    const trackRowActionsSetting = createToggleRow({
        label: "Buy/Wish button for singles",
        description: "Show per-track buy and wishlist actions. Turn off to save a little loading work.",
        checked: CONFIG.enableTrackRowActions,
        onChange: createBooleanSettingHandler("enableTrackRowActions", refreshRenderedTrackActionButtons),
    });
    const autoFillPriceSetting = createToggleRow({
        label: "Auto-fill minimum price",
        description: "Automatically fill the minimum price into the buy dialog. Turn off to enter a custom price.",
        checked: CONFIG.autoFillMinimumPrice,
        onChange: createBooleanSettingHandler("autoFillMinimumPrice"),
    });
    const continuousModeSetting = createToggleRow({
        label: "Continuous mode",
        description: "When one release finishes, keep going to the next playable release in the feed.",
        checked: CONFIG.continuousMode,
        onChange: createBooleanSettingHandler("continuousMode", onContinuousModeChange),
    });
    const collectionCountsSetting = createToggleRow({
        label: "Collection counts",
        description: "Show how many collections a release appears in. Uses extra Bandcamp requests.",
        checked: CONFIG.showCollectionCounts,
        onChange: createBooleanSettingHandler("showCollectionCounts", refreshArtistMusicCollectionCounts),
    });
    const tagSearchSetting = createToggleRow({
        label: "Tag search (experimental)",
        description: buildTagSearchSettingDescription(),
        checked: CONFIG.enableTagSearch,
        onChange: createBooleanSettingHandler("enableTagSearch", applyTagSearchSetting),
    });

    const clearCacheDescription = el("span", {
        className: "bcampx-player-settings-description",
        text: "Clear cached release details and tag index data. Your settings and shortcuts are kept.",
    });
    const clearCacheButton = el("button", {
        type: "button",
        className: "bcampx-settings-action-button",
        text: "Clear cache",
        on: {
            click: async (event) => {
                event.preventDefault();
                if (clearCacheButton.disabled) {
                    return;
                }
                clearCacheButton.disabled = true;
                clearCacheButton.textContent = "Clearing…";
                try {
                    const result = await clearCachedStorageData();
                    const count = Number(result && result.removedCount) || 0;
                    settingsRuntime.saveError = "";
                    syncSettingsSaveErrorBanner();
                    refreshTagSearchSettingProgress();
                    clearCacheDescription.textContent =
                        count > 0
                            ? `Cleared ${count} cached ${count === 1 ? "entry" : "entries"}. Your settings and shortcuts were kept.`
                            : "Cache is already empty. Your settings and shortcuts were kept.";
                } catch (error) {
                    clearCacheDescription.textContent =
                        (error && error.message) ||
                        "Could not clear cached data. Refresh this tab and try again.";
                } finally {
                    clearCacheButton.disabled = false;
                    clearCacheButton.textContent = "Clear cache";
                }
            },
        },
    });

    const panel = createPanel(
        "utility",
        "Utility",
        null,
        el(
            "div",
            "bcampx-settings-card",
            trackRowActionsSetting.row,
            autoFillPriceSetting.row,
            continuousModeSetting.row,
            collectionCountsSetting.row,
            tagSearchSetting.row,
        ),
        el(
            "div",
            "bcampx-settings-card bcampx-settings-card--compact",
            el(
                "div",
                "bcampx-settings-action-row",
                el(
                    "div",
                    "bcampx-player-settings-copy",
                    el("span", { className: "bcampx-player-settings-label", text: "Local cache" }),
                    clearCacheDescription,
                ),
                clearCacheButton,
            ),
        ),
    );

    return {
        panel,
        trackRowActionsSetting,
        autoFillPriceSetting,
        continuousModeSetting,
        collectionCountsSetting,
        tagSearchSetting,
        clearCacheButton,
        clearCacheDescription,
    };
}

function buildAppearancePanel() {
    const appearanceOptionCards = {};
    let appearanceAdaptiveStatus = null;

    const cards = APPEARANCE_OPTIONS.map((option) => {
        const radio = el("input", {
            type: "radio",
            name: "bcampx-player-appearance",
            value: option.id,
            className: "bcampx-settings-appearance-radio",
            on: {
                change: () => {
                    if (!radio.checked) {
                        return;
                    }
                    CONFIG.playerAppearance = normalizePlayerAppearance(option.id);
                    syncAppearanceSettingsView();
                    if (typeof settingsRuntime.onAppearanceChange === "function") {
                        settingsRuntime.onAppearanceChange();
                    }
                    void persistSettingsWithFeedback();
                },
            },
        });
        const liveStatus = option.id === "auto" ? el("span", "bcampx-settings-appearance-live") : null;
        if (liveStatus) {
            appearanceAdaptiveStatus = liveStatus;
        }
        const card = el(
            "label",
            { className: "bcampx-settings-appearance-card", dataset: { appearanceMode: option.id } },
            radio,
            createAppearancePreview(option.id),
            el(
                "span",
                "bcampx-settings-appearance-copy",
                el("span", { className: "bcampx-settings-appearance-title", text: option.title }),
                el("span", { className: "bcampx-settings-appearance-desc", text: option.description }),
                liveStatus,
            ),
            el("span", { className: "bcampx-settings-radio-dot", attrs: { "aria-hidden": "true" } }),
        );
        appearanceOptionCards[option.id] = { card, radio };
        return card;
    });

    const panel = createPanel(
        "appearance",
        "Appearance",
        null,
        el("div", { className: "bcampx-settings-appearance-list", attrs: { role: "radiogroup", "aria-label": "Player layout style" } }, ...cards),
    );

    return { panel, appearanceOptionCards, appearanceAdaptiveStatus };
}

function buildShortcutsPanel() {
    const resetAllButton = el(
        "button",
        {
            type: "button",
            className: "bcampx-settings-action-button",
            on: {
                click: (event) => {
                    event.preventDefault();
                    CONFIG.keyboardShortcuts = createDefaultKeyboardShortcuts();
                    stopShortcutCapture("Restored all shortcuts to defaults.", "info");
                    notifyShortcutsChanged();
                },
            },
        },
        createPlayerIcon("reset"),
        el("span", { text: "Reset all" }),
    );

    const keyboardShortcutsSetting = createToggleRow({
        label: "Enable keyboard shortcuts",
        checked: CONFIG.enableKeyboardShortcuts,
        onChange: createBooleanSettingHandler("enableKeyboardShortcuts", () => {
            if (typeof settingsRuntime.onShortcutsChange === "function") {
                settingsRuntime.onShortcutsChange();
            }
        }),
        rowClassName: "bcampx-settings-master-toggle",
    });

    const statusBanner = el("div", {
        className: "bcampx-settings-status-banner",
        hidden: true,
        attrs: { role: "status", "aria-live": "polite" },
    });

    const shortcutRowRefs = new Map();
    const groups = SHORTCUT_GROUPS.map((group) => {
        const rows = SHORTCUT_ACTIONS.filter((item) => item.group === group.id).map((descriptor) => {
            const controls = el("div", "bcampx-settings-shortcut-keys");
            const resetButton = el(
                "button",
                {
                    type: "button",
                    className: "bcampx-settings-icon-button",
                    attrs: {
                        "aria-label": `Reset ${descriptor.label} shortcut`,
                        title: "Reset to default",
                    },
                    on: {
                        click: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            CONFIG.keyboardShortcuts = resetActionShortcuts(
                                CONFIG.keyboardShortcuts,
                                descriptor.id,
                            );
                            stopShortcutCapture(`Reset ${descriptor.label} to default.`, "info");
                            notifyShortcutsChanged();
                        },
                    },
                },
                createPlayerIcon("reset"),
            );
            shortcutRowRefs.set(descriptor.id, { controls, resetButton });
            return el(
                "div",
                { className: "bcampx-settings-shortcut-row", dataset: { shortcutAction: descriptor.id } },
                el("div", "bcampx-settings-shortcut-copy", el("div", { className: "bcampx-settings-shortcut-label", text: descriptor.label })),
                el("div", "bcampx-settings-shortcut-right", controls, resetButton),
            );
        });
        return el(
            "div",
            "bcampx-settings-shortcut-group",
            el("div", { className: "bcampx-settings-group-title", text: group.label }),
            el("div", "bcampx-settings-card", ...rows),
        );
    });

    const shortcutsList = el("div", "bcampx-settings-shortcuts-list", ...groups);
    const panel = createPanel(
        "shortcuts",
        "Keyboard Shortcuts",
        resetAllButton,
        el("div", "bcampx-settings-card bcampx-settings-card--compact", keyboardShortcutsSetting.row),
        statusBanner,
        shortcutsList,
    );

    return {
        panel,
        keyboardShortcutsSetting,
        shortcutsList,
        shortcutsStatusBanner: statusBanner,
        shortcutsResetAllButton: resetAllButton,
        shortcutRowRefs,
    };
}

function buildCreditPanel() {
    const emblem = APP_ICON_DATA_URL
        ? el("img", {
              className: "bcampx-settings-credit-icon",
              src: APP_ICON_DATA_URL,
              alt: "Bandcamplifier",
              width: 44,
              height: 44,
              draggable: false,
          })
        : el("div", { className: "bcampx-settings-credit-emblem", text: "BC", attrs: { "aria-hidden": "true" } });

    const hero = el(
        "div",
        "bcampx-settings-credit-hero",
        el(
            "div",
            "bcampx-settings-credit-top",
            emblem,
            el(
                "div",
                "bcampx-settings-credit-meta",
                el(
                    "div",
                    "bcampx-settings-credit-name-row",
                    el("span", { className: "bcampx-settings-credit-name", text: "Bandcamplifier" }),
                    SCRIPT_VERSION ? el("span", { className: "bcampx-settings-badge", text: `v${SCRIPT_VERSION}` }) : null,
                ),
                el(
                    "div",
                    "bcampx-settings-credit-byline",
                    "Made by ",
                    el("a", {
                        className: "bcampx-player-settings-footer-link",
                        href: "https://www.instagram.com/chuan_p/",
                        target: "_blank",
                        rel: "noopener noreferrer",
                        text: "@chuan_p",
                    }),
                    " (with Gemini 4 Neon)",
                ),
            ),
        ),
    );

    const linksCard = el(
        "div",
        "bcampx-settings-card bcampx-settings-credit-links",
        ...[...CREDIT_LINKS, { ...resolveReviewLink(), resolvesSupportPrompt: true }].map((item) =>
            el(
                "a",
                {
                    className: "bcampx-settings-credit-link-row",
                    href: item.href,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    on: item.resolvesSupportPrompt
                        ? {
                              click: () => {
                                  void markSupportPromptCompleted();
                              },
                          }
                        : null,
                },
                el(
                    "span",
                    "bcampx-settings-credit-link-copy",
                    el("span", { className: "bcampx-settings-credit-link-label", text: item.label }),
                    el("span", { className: "bcampx-settings-credit-link-meta", text: item.meta }),
                ),
                el("span", "bcampx-settings-credit-link-arrow", createPlayerIcon("open")),
            ),
        ),
    );

    return {
        panel: createPanel(
            "credit",
            "Credit",
            null,
            hero,
            linksCard,
            el("div", { className: "bcampx-settings-credit-footer", text: "Open source under the MIT License." }),
        ),
    };
}

export function createPlayerSettingsMenu({
    onContinuousModeChange = null,
    onAppearanceChange = null,
    onShortcutsChange = null,
} = {}) {
    settingsRuntime.onAppearanceChange = onAppearanceChange;
    settingsRuntime.onShortcutsChange = onShortcutsChange;

    const standalone = isStandaloneSettingsPage();
    const settingsTabButtons = {};
    const nav = el(
        "nav",
        {
            className: "bcampx-settings-nav",
            attrs: { role: "tablist", "aria-label": "Settings sections" },
            on: {
                keydown: (event) => {
                    if (!event || settingsRuntime.captureTarget) {
                        return;
                    }
                    const baseIndex = Math.max(0, SETTINGS_TABS.findIndex((t) => t.id === STATE.playerSettingsTab));
                    let nextIndex = -1;
                    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                        nextIndex = (baseIndex + 1) % SETTINGS_TABS.length;
                    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                        nextIndex = (baseIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
                    } else if (event.key === "Home") {
                        nextIndex = 0;
                    } else if (event.key === "End") {
                        nextIndex = SETTINGS_TABS.length - 1;
                    }
                    if (nextIndex < 0) {
                        return;
                    }
                    event.preventDefault();
                    const nextTab = SETTINGS_TABS[nextIndex];
                    setActiveSettingsTab(nextTab.id);
                    focusElementSafely(settingsTabButtons[nextTab.id]);
                },
            },
        },
        ...SETTINGS_TABS.map((tab) => {
            const tabButton = el(
                "button",
                {
                    type: "button",
                    id: `bcampx-settings-tab-${tab.id}`,
                    className: "bcampx-settings-nav-item",
                    dataset: { settingsTab: tab.id },
                    attrs: { role: "tab", "aria-controls": `bcampx-settings-panel-${tab.id}` },
                    on: { click: () => setActiveSettingsTab(tab.id) },
                },
                el("span", "bcampx-settings-nav-icon", createPlayerIcon(tab.icon)),
                el("span", { className: "bcampx-settings-nav-label", text: tab.label }),
            );
            settingsTabButtons[tab.id] = tabButton;
            return tabButton;
        }),
    );

    const settingsSaveErrorBanner = el("div", {
        className: "bcampx-settings-save-error",
        hidden: true,
        attrs: { role: "alert" },
    });

    const utility = buildUtilityPanel(onContinuousModeChange);
    const appearance = buildAppearancePanel();
    const shortcuts = buildShortcutsPanel();
    const credit = buildCreditPanel();

    const settingsPanels = {
        utility: utility.panel,
        appearance: appearance.panel,
        shortcuts: shortcuts.panel,
        credit: credit.panel,
    };

    const settingsDialog = el(
        "section",
        {
            className: "bcampx-settings-dialog",
            tabIndex: -1,
            attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Bandcamplifier Settings" },
        },
        el(
            "header",
            "bcampx-settings-header",
            el("h2", { className: "bcampx-settings-title", text: "Settings" }),
            el(
                "button",
                {
                    type: "button",
                    className: "bcampx-settings-close",
                    attrs: {
                        "aria-label": standalone ? "Close settings tab" : "Close settings",
                        title: standalone ? "Close tab" : "Close (Esc)",
                    },
                    on: { click: () => closePlayerSettingsMenu() },
                },
                createPlayerIcon("close"),
            ),
        ),
        el(
            "div",
            "bcampx-settings-body",
            nav,
            el(
                "div",
                "bcampx-settings-content",
                settingsSaveErrorBanner,
                utility.panel,
                appearance.panel,
                shortcuts.panel,
                credit.panel,
            ),
        ),
    );

    const settingsMenu = el(
        "div",
        {
            className: `bcampx-settings-backdrop${standalone ? " is-standalone" : ""}`,
            hidden: true,
            on: {
                click: (event) => {
                    if (event.target === settingsMenu && !isStandaloneSettingsPage()) {
                        closePlayerSettingsMenu();
                    }
                },
            },
        },
        settingsDialog,
    );

    return {
        settingsMenu,
        settingsDialog,
        settingsSaveErrorBanner,
        settingsTabButtons,
        settingsPanels,
        trackRowActionsSetting: utility.trackRowActionsSetting,
        autoFillPriceSetting: utility.autoFillPriceSetting,
        continuousModeSetting: utility.continuousModeSetting,
        collectionCountsSetting: utility.collectionCountsSetting,
        tagSearchSetting: utility.tagSearchSetting,
        clearCacheButton: utility.clearCacheButton,
        clearCacheDescription: utility.clearCacheDescription,
        keyboardShortcutsSetting: shortcuts.keyboardShortcutsSetting,
        appearanceOptionCards: appearance.appearanceOptionCards,
        appearanceAdaptiveStatus: appearance.appearanceAdaptiveStatus,
        shortcutsList: shortcuts.shortcutsList,
        shortcutsStatusBanner: shortcuts.shortcutsStatusBanner,
        shortcutsResetAllButton: shortcuts.shortcutsResetAllButton,
        shortcutRowRefs: shortcuts.shortcutRowRefs,
    };
}
