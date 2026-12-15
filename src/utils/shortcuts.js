export const SHORTCUT_GROUPS = [
    { id: "playback", label: "Playback" },
    { id: "navigation", label: "Navigation" },
    { id: "actions", label: "Actions" },
];

export const SHORTCUT_ACTIONS = [
    {
        id: "toggle-play",
        group: "playback",
        label: "Play / Pause",
        defaultBindings: ["Space"],
        maxBindings: 1,
        action: { type: "toggle-play" },
        allowRepeat: false,
    },
    {
        id: "seek-backward",
        group: "playback",
        label: "Jump back (10s)",
        defaultBindings: ["ArrowLeft", "h"],
        maxBindings: 2,
        action: { type: "seek", deltaSeconds: -10 },
        allowRepeat: true,
    },
    {
        id: "seek-forward",
        group: "playback",
        label: "Jump forward (10s)",
        defaultBindings: ["ArrowRight", "l"],
        maxBindings: 2,
        action: { type: "seek", deltaSeconds: 10 },
        allowRepeat: true,
    },
    {
        id: "seek-backward-long",
        group: "playback",
        label: "Jump back (30s)",
        defaultBindings: ["Shift+ArrowLeft", "Shift+h"],
        maxBindings: 2,
        action: { type: "seek", deltaSeconds: -30 },
        allowRepeat: true,
    },
    {
        id: "seek-forward-long",
        group: "playback",
        label: "Jump forward (30s)",
        defaultBindings: ["Shift+ArrowRight", "Shift+l"],
        maxBindings: 2,
        action: { type: "seek", deltaSeconds: 30 },
        allowRepeat: true,
    },
    {
        id: "toggle-mute",
        group: "playback",
        label: "Mute / Unmute",
        defaultBindings: ["m"],
        maxBindings: 1,
        action: { type: "toggle-mute" },
        allowRepeat: false,
    },
    {
        id: "next-track",
        group: "navigation",
        label: "Next track",
        defaultBindings: ["j"],
        maxBindings: 1,
        action: { type: "next-track" },
        allowRepeat: false,
    },
    {
        id: "previous-track",
        group: "navigation",
        label: "Previous track",
        defaultBindings: ["k"],
        maxBindings: 1,
        action: { type: "previous-track" },
        allowRepeat: false,
    },
    {
        id: "next-release",
        group: "navigation",
        label: "Next release",
        defaultBindings: ["Shift+j", "]"],
        maxBindings: 2,
        action: { type: "next-release" },
        allowRepeat: false,
    },
    {
        id: "previous-release",
        group: "navigation",
        label: "Previous release",
        defaultBindings: ["Shift+k", "["],
        maxBindings: 2,
        action: { type: "previous-release" },
        allowRepeat: false,
    },
    {
        id: "toggle-wishlist",
        group: "actions",
        label: "Toggle wishlist",
        defaultBindings: ["w"],
        maxBindings: 1,
        action: { type: "toggle-wishlist" },
        allowRepeat: false,
    },
    {
        id: "scroll-to-active",
        group: "actions",
        label: "Locate active track",
        defaultBindings: ["g"],
        maxBindings: 1,
        action: { type: "scroll-to-active" },
        allowRepeat: false,
    },
    {
        id: "open-release",
        group: "actions",
        label: "Open release",
        defaultBindings: ["o"],
        maxBindings: 1,
        action: { type: "open-release" },
        allowRepeat: false,
    },
];

const SHORTCUT_ACTION_BY_ID = new Map(
    SHORTCUT_ACTIONS.map((descriptor) => [descriptor.id, descriptor]),
);

const BARE_MODIFIER_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "CapsLock",
    "NumLock",
    "ScrollLock",
    "OS",
    "Dead",
    "Process",
    "Unidentified",
    "AltGraph",
]);

const CODE_TO_PUNCTUATION = {
    Comma: ",",
    Period: ".",
    BracketLeft: "[",
    BracketRight: "]",
    Slash: "/",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Minus: "-",
    Equal: "=",
    Backquote: "`",
};

const SHIFTED_SYMBOL_TO_BASE = {
    "<": ",",
    ">": ".",
    "{": "[",
    "}": "]",
    "?": "/",
    "|": "\\",
    ":": ";",
    '"': "'",
    _: "-",
    "+": "=",
    "~": "`",
};

const NAMED_KEY_MAP = new Map([
    ["space", "Space"],
    ["spacebar", "Space"],
    [" ", "Space"],
    ["arrowleft", "ArrowLeft"],
    ["arrowright", "ArrowRight"],
    ["arrowup", "ArrowUp"],
    ["arrowdown", "ArrowDown"],
    ["enter", "Enter"],
    ["tab", "Tab"],
    ["backspace", "Backspace"],
    ["delete", "Delete"],
    ["home", "Home"],
    ["end", "End"],
    ["pageup", "PageUp"],
    ["pagedown", "PageDown"],
    ["escape", "Escape"],
    ["esc", "Escape"],
]);

const DISPLAY_KEY_LABELS = {
    Space: "Space",
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Backspace: "⌫",
    Delete: "Del",
    Enter: "Enter",
    Tab: "Tab",
    PageUp: "PgUp",
    PageDown: "PgDn",
};

const MODIFIER_LABELS_BY_PLATFORM = {
    mac: {
        Ctrl: "⌃",
        Alt: "⌥",
        Shift: "⇧",
        Meta: "⌘",
    },
    windows: {
        Ctrl: "Ctrl",
        Alt: "Alt",
        Shift: "Shift",
        Meta: "Win",
    },
    other: {
        Ctrl: "Ctrl",
        Alt: "Alt",
        Shift: "Shift",
        Meta: "Super",
    },
};

export function detectShortcutPlatform(nav = typeof navigator !== "undefined" ? navigator : null) {
    if (!nav || typeof nav !== "object") {
        return "other";
    }

    const rawPlatform =
        (nav.userAgentData && typeof nav.userAgentData.platform === "string"
            ? nav.userAgentData.platform
            : "") ||
        (typeof nav.platform === "string" ? nav.platform : "") ||
        (typeof nav.userAgent === "string" ? nav.userAgent : "");

    if (/mac|iphone|ipad|ipod/i.test(rawPlatform)) {
        return "mac";
    }

    if (/win/i.test(rawPlatform)) {
        return "windows";
    }

    return "other";
}

function formatModifierLabel(modifier, platform) {
    const resolvedPlatform =
        platform && Object.prototype.hasOwnProperty.call(MODIFIER_LABELS_BY_PLATFORM, platform)
            ? platform
            : detectShortcutPlatform();
    const map = MODIFIER_LABELS_BY_PLATFORM[resolvedPlatform] || MODIFIER_LABELS_BY_PLATFORM.other;
    return map[modifier] || modifier;
}

export function getShortcutCaptureHint(options = {}) {
    const platform =
        options && options.platform ? options.platform : detectShortcutPlatform();
    if (platform === "mac") {
        return "Press any key combination (⌘ Cmd, ⌥ Option, ⌃ Ctrl, ⇧ Shift), or Esc to cancel.";
    }
    if (platform === "windows") {
        return "Press any key combination (Ctrl, Alt, Shift), or Esc to cancel.";
    }
    return "Press any key combination (Ctrl, Alt, Shift, Super), or Esc to cancel.";
}

export function createDefaultKeyboardShortcuts() {
    const bindings = {};
    for (const descriptor of SHORTCUT_ACTIONS) {
        bindings[descriptor.id] = [...descriptor.defaultBindings];
    }
    return bindings;
}

export const DEFAULT_KEYBOARD_SHORTCUTS = createDefaultKeyboardShortcuts();

function normalizeBaseKey(rawKey) {
    if (typeof rawKey !== "string" || !rawKey.length) {
        return "";
    }

    if (rawKey === " ") {
        return "Space";
    }

    const trimmed = rawKey.trim();
    if (!trimmed) {
        return "";
    }

    if (BARE_MODIFIER_KEYS.has(trimmed)) {
        return "";
    }

    const lower = trimmed.toLowerCase();
    if (NAMED_KEY_MAP.has(lower)) {
        return NAMED_KEY_MAP.get(lower);
    }

    if (/^f([1-9]|1[0-2])$/i.test(trimmed)) {
        return trimmed.toUpperCase();
    }

    if (trimmed.length === 1) {
        const codePoint = trimmed.charCodeAt(0);
        if (codePoint >= 0x21 && codePoint <= 0x7e) {
            return lower;
        }
    }

    return "";
}

function buildComboString({ ctrl, alt, shift, meta, baseKey }) {
    if (!baseKey) {
        return "";
    }

    const parts = [];
    if (ctrl) parts.push("Ctrl");
    if (alt) parts.push("Alt");
    if (shift) parts.push("Shift");
    if (meta) parts.push("Meta");
    parts.push(baseKey);
    return parts.join("+");
}

export function normalizeShortcutCombo(raw) {
    if (typeof raw !== "string") {
        return "";
    }

    const value = raw === " " ? "Space" : raw.trim();
    if (!value) {
        return "";
    }

    // Handle bare "+" key safely.
    if (value === "+") {
        return "Shift+=";
    }

    const tokens = [];
    let current = "";
    for (let index = 0; index < value.length; index += 1) {
        const ch = value[index];
        if (ch === "+" && current.length > 0 && index < value.length - 1) {
            tokens.push(current);
            current = "";
        } else {
            current += ch;
        }
    }
    if (current.length > 0) {
        tokens.push(current);
    }

    let ctrl = false;
    let alt = false;
    let shift = false;
    let meta = false;
    let rawBase = "";

    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        const lower = token.trim().toLowerCase();
        const isLast = index === tokens.length - 1;
        if (!isLast) {
            if (lower === "ctrl" || lower === "control") {
                ctrl = true;
                continue;
            }
            if (lower === "alt" || lower === "option") {
                alt = true;
                continue;
            }
            if (lower === "shift") {
                shift = true;
                continue;
            }
            if (lower === "meta" || lower === "cmd" || lower === "command") {
                meta = true;
                continue;
            }
        }
        rawBase = token;
    }

    if (Object.prototype.hasOwnProperty.call(SHIFTED_SYMBOL_TO_BASE, rawBase)) {
        shift = true;
        rawBase = SHIFTED_SYMBOL_TO_BASE[rawBase];
    }

    const baseKey = normalizeBaseKey(rawBase);
    if (!baseKey || baseKey === "Escape") {
        return "";
    }

    return buildComboString({ ctrl, alt, shift, meta, baseKey });
}

const RESERVED_SINGLE_KEYS = new Set(["F5", "F11", "F12"]);

const RESERVED_PRIMARY_MOD_KEYS = new Set([
    "w",
    "t",
    "n",
    "q",
    "r",
    "l",
    "f",
    "p",
    "c",
    "v",
    "x",
    "a",
    "z",
    "h",
    "F4",
]);

const RESERVED_PRIMARY_SHIFT_MOD_KEYS = new Set([
    "w",
    "t",
    "n",
    "r",
    "p",
    "i",
    "j",
    "c",
    "z",
]);

function isLatinLetterKey(rawKey) {
    if (typeof rawKey !== "string" || rawKey.length !== 1) {
        return false;
    }

    try {
        return /^\p{Script=Latin}$/u.test(rawKey);
    } catch (_error) {
        return /[A-Za-z\u00C0-\u024F]/.test(rawKey);
    }
}

export function getShortcutRestrictionReason(rawCombo, options = {}) {
    const normalized = normalizeShortcutCombo(rawCombo);
    if (!normalized) {
        return "";
    }

    const parts = normalized.split("+");
    const baseKey = parts.pop();
    const hasCtrl = parts.includes("Ctrl");
    const hasAlt = parts.includes("Alt");
    const hasShift = parts.includes("Shift");
    const hasMeta = parts.includes("Meta");
    const hasPrimary = hasCtrl || hasMeta;
    const formatted = formatShortcutCombo(normalized, options);

    if (baseKey === "Tab") {
        return `${formatted} is reserved for keyboard navigation and cannot be assigned.`;
    }

    if (!hasCtrl && !hasAlt && !hasShift && !hasMeta && RESERVED_SINGLE_KEYS.has(baseKey)) {
        return `${formatted} is reserved by the browser and cannot be assigned.`;
    }

    if (
        hasAlt &&
        !hasCtrl &&
        !hasMeta &&
        !hasShift &&
        (baseKey === "F4" || baseKey === "ArrowLeft" || baseKey === "ArrowRight")
    ) {
        return `${formatted} is reserved by the browser and cannot be assigned.`;
    }

    if (
        hasMeta &&
        !hasCtrl &&
        !hasAlt &&
        !hasShift &&
        (baseKey === "ArrowLeft" ||
            baseKey === "ArrowRight" ||
            baseKey === "[" ||
            baseKey === "]")
    ) {
        return `${formatted} is reserved by the browser and cannot be assigned.`;
    }

    if (hasPrimary && !hasAlt) {
        if (!hasShift && RESERVED_PRIMARY_MOD_KEYS.has(baseKey)) {
            return `${formatted} is reserved by the browser and cannot be assigned.`;
        }
        if (hasShift && RESERVED_PRIMARY_SHIFT_MOD_KEYS.has(baseKey)) {
            return `${formatted} is reserved by the browser and cannot be assigned.`;
        }
    }

    return "";
}

export function eventToShortcutCombo(event) {
    if (!event || typeof event !== "object") {
        return "";
    }

    const key = typeof event.key === "string" ? event.key : "";
    const code = typeof event.code === "string" ? event.code : "";

    if (BARE_MODIFIER_KEYS.has(key)) {
        return "";
    }

    const ctrl = !!event.ctrlKey;
    const alt = !!event.altKey;
    const meta = !!event.metaKey;
    let shift = !!event.shiftKey;
    let baseKey = "";

    if (key === " " || key === "Spacebar" || code === "Space") {
        baseKey = "Space";
    } else if (
        shift &&
        Object.prototype.hasOwnProperty.call(SHIFTED_SYMBOL_TO_BASE, key)
    ) {
        baseKey = SHIFTED_SYMBOL_TO_BASE[key];
    } else {
        baseKey = normalizeBaseKey(key);
        if (!baseKey && (ctrl || alt || meta || !isLatinLetterKey(key))) {
            if (Object.prototype.hasOwnProperty.call(CODE_TO_PUNCTUATION, code)) {
                baseKey = CODE_TO_PUNCTUATION[code];
            } else if (/^Key([A-Z])$/.test(code)) {
                baseKey = code.slice(3).toLowerCase();
            } else if (/^Digit([0-9])$/.test(code)) {
                baseKey = code.slice(5);
            }
        }
    }

    if (!baseKey) {
        return "";
    }

    return normalizeShortcutCombo(
        buildComboString({ ctrl, alt, shift, meta, baseKey }),
    );
}

export function normalizeKeyboardShortcuts(raw) {
    const source = raw && typeof raw === "object" ? raw : null;
    const normalized = {};

    for (const descriptor of SHORTCUT_ACTIONS) {
        const hasOverride = Boolean(
            source &&
                Object.prototype.hasOwnProperty.call(source, descriptor.id),
        );
        if (!hasOverride) {
            normalized[descriptor.id] = [...descriptor.defaultBindings];
            continue;
        }

        const rawList = Array.isArray(source[descriptor.id])
            ? source[descriptor.id]
            : typeof source[descriptor.id] === "string"
              ? [source[descriptor.id]]
              : [];

        const cleaned = [];
        for (const entry of rawList) {
            const combo = normalizeShortcutCombo(entry);
            if (combo && !cleaned.includes(combo)) {
                cleaned.push(combo);
            }
            if (cleaned.length >= descriptor.maxBindings) {
                break;
            }
        }
        normalized[descriptor.id] = cleaned;
    }

    return normalized;
}

export function formatShortcutCombo(combo, options = {}) {
    const normalized = normalizeShortcutCombo(combo);
    if (!normalized) {
        return "";
    }

    const platform =
        options && options.platform ? options.platform : detectShortcutPlatform();
    const parts = normalized.split("+");
    const base = parts.pop();
    const formattedModifiers = parts.map((mod) =>
        formatModifierLabel(mod, platform),
    );
    const formattedBase =
        DISPLAY_KEY_LABELS[base] ||
        (base.length === 1 && base >= "a" && base <= "z"
            ? base.toUpperCase()
            : base);

    return formattedModifiers.length
        ? `${formattedModifiers.join(" + ")} + ${formattedBase}`
        : formattedBase;
}

export function getPrimaryShortcutLabel(bindings, actionId, options = {}) {
    const source =
        bindings && typeof bindings === "object"
            ? bindings
            : DEFAULT_KEYBOARD_SHORTCUTS;
    const list = Array.isArray(source[actionId])
        ? source[actionId]
        : DEFAULT_KEYBOARD_SHORTCUTS[actionId] || [];
    for (const combo of list) {
        const label = formatShortcutCombo(combo, options);
        if (label) {
            return label;
        }
    }
    return "";
}

export function isActionShortcutsDefault(bindings, actionId) {
    const descriptor = SHORTCUT_ACTION_BY_ID.get(actionId);
    if (!descriptor) {
        return true;
    }

    const current = Array.isArray(bindings && bindings[actionId])
        ? bindings[actionId]
        : descriptor.defaultBindings;
    if (current.length !== descriptor.defaultBindings.length) {
        return false;
    }

    return current.every(
        (value, index) => value === descriptor.defaultBindings[index],
    );
}

export function serializeKeyboardShortcutOverrides(bindings) {
    const normalized = normalizeKeyboardShortcuts(bindings);
    const overrides = {};
    for (const descriptor of SHORTCUT_ACTIONS) {
        if (!isActionShortcutsDefault(normalized, descriptor.id)) {
            overrides[descriptor.id] = [...normalized[descriptor.id]];
        }
    }
    return overrides;
}

export function areAllShortcutsDefault(bindings) {
    return SHORTCUT_ACTIONS.every((descriptor) =>
        isActionShortcutsDefault(bindings, descriptor.id),
    );
}

export function assignShortcutCombo(bindings, actionId, slotIndex, rawCombo) {
    const descriptor = SHORTCUT_ACTION_BY_ID.get(actionId);
    const combo = normalizeShortcutCombo(rawCombo);
    const nextBindings = normalizeKeyboardShortcuts(bindings);
    if (!descriptor || !combo) {
        return {
            nextBindings,
            displacedAction: null,
            changed: false,
            reason: "That key cannot be assigned as a shortcut.",
        };
    }

    const restrictionReason = getShortcutRestrictionReason(combo);
    if (restrictionReason) {
        return {
            nextBindings,
            displacedAction: null,
            changed: false,
            reason: restrictionReason,
        };
    }

    let displacedAction = null;
    for (const candidate of SHORTCUT_ACTIONS) {
        if (candidate.id === actionId) {
            continue;
        }
        const existing = nextBindings[candidate.id] || [];
        if (existing.includes(combo)) {
            nextBindings[candidate.id] = existing.filter(
                (item) => item !== combo,
            );
            displacedAction = candidate;
        }
    }

    const currentList = [...(nextBindings[actionId] || [])];
    const clampedSlot = Math.max(
        0,
        Math.min(Number(slotIndex) || 0, descriptor.maxBindings - 1),
    );
    while (currentList.length <= clampedSlot) {
        currentList.push("");
    }
    currentList[clampedSlot] = combo;

    const deduped = [];
    for (const item of currentList) {
        if (item && !deduped.includes(item)) {
            deduped.push(item);
        }
    }
    nextBindings[actionId] = deduped.slice(0, descriptor.maxBindings);

    return { nextBindings, displacedAction, changed: true };
}

export function clearShortcutSlot(bindings, actionId, slotIndex) {
    const descriptor = SHORTCUT_ACTION_BY_ID.get(actionId);
    const nextBindings = normalizeKeyboardShortcuts(bindings);
    if (!descriptor) {
        return nextBindings;
    }

    const currentList = [...(nextBindings[actionId] || [])];
    const idx = Number(slotIndex) || 0;
    if (idx >= 0 && idx < currentList.length) {
        currentList.splice(idx, 1);
    }
    nextBindings[actionId] = currentList;
    return nextBindings;
}

export function resetActionShortcuts(bindings, actionId) {
    const descriptor = SHORTCUT_ACTION_BY_ID.get(actionId);
    const nextBindings = normalizeKeyboardShortcuts(bindings);
    if (!descriptor) {
        return nextBindings;
    }

    // Clear conflicts on other actions if restoring a default that was moved.
    for (const defaultCombo of descriptor.defaultBindings) {
        for (const candidate of SHORTCUT_ACTIONS) {
            if (candidate.id === actionId) {
                continue;
            }
            nextBindings[candidate.id] = (nextBindings[candidate.id] || []).filter(
                (item) => item !== defaultCombo,
            );
        }
    }

    nextBindings[actionId] = [...descriptor.defaultBindings];
    return nextBindings;
}
