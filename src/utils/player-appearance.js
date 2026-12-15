export const PLAYER_APPEARANCE_MODES = ["auto", "compact", "classic"];

export const DEFAULT_PLAYER_APPEARANCE = "auto";

export const PLAYER_ADAPTIVE_MAX_WIDTH = 1280;
export const PLAYER_ADAPTIVE_MAX_HEIGHT = 760;

export function normalizePlayerAppearance(value) {
    if (typeof value === "string") {
        const normalized = value.trim().toLowerCase();
        if (PLAYER_APPEARANCE_MODES.includes(normalized)) {
            return normalized;
        }
    }

    return DEFAULT_PLAYER_APPEARANCE;
}

export function resolveEffectivePlayerStyle(
    mode,
    { width = 0, height = 0 } = {},
) {
    const normalized = normalizePlayerAppearance(mode);
    if (normalized === "compact" || normalized === "classic") {
        return normalized;
    }

    const viewportWidth = Number(width) || 0;
    const viewportHeight = Number(height) || 0;
    if (
        (viewportWidth > 0 && viewportWidth <= PLAYER_ADAPTIVE_MAX_WIDTH) ||
        (viewportHeight > 0 && viewportHeight <= PLAYER_ADAPTIVE_MAX_HEIGHT)
    ) {
        return "compact";
    }

    return "classic";
}
