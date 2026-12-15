// Lightweight callback registries so lower layers do not import upper layers
// or form circular dependencies with each other.

export const TAG_INDEX_UI_HOOKS = {
    scheduleFeedSync: () => {},
    refreshProgress: () => {},
    isProfileOwner: () => false,
    buildNativeRelease: () => null,
};

export function registerTagIndexUiHooks(hooks) {
    Object.assign(TAG_INDEX_UI_HOOKS, hooks);
}

export const TAG_INDEX_PACING_HOOKS = {
    isRateLimitError: (error) => {
        const message = String((error && error.message) || error || "");
        return /HTTP\s*429|too many requests|rate.?limit/i.test(message);
    },
    waitTurn: async () => {},
    activateCooldown: async () => 0,
};

export function registerTagIndexPacingHooks(hooks) {
    Object.assign(TAG_INDEX_PACING_HOOKS, hooks);
}

export const FEED_RUNTIME_HOOKS = {
    ensureCardController: () => null,
    queueAutoFetch: () => {},
    scheduleScan: () => {},
    suspendMutationObserver: () => {},
    resumeMutationObserver: () => {},
    updateAutoFetchDebugState: () => {},
    getStoryCardsFromRoots: () => [],
    isBcampxInternalMutationNode: () => false,
};

export function registerFeedRuntimeHooks(hooks) {
    Object.assign(FEED_RUNTIME_HOOKS, hooks);
}

export const PLAYER_UI_HOOKS = {
    playOwnFanTrackAfterLoadingStream: async () => {},
    playMergedTrackTitle: async () => {},
    clearPlayerWishlistStateRetry: () => {},
    setFavoriteButtonState: () => {},
    syncFavoriteButtonState: () => {},
};

export function registerPlayerUiHooks(hooks) {
    Object.assign(PLAYER_UI_HOOKS, hooks);
}

export const CARD_RENDER_HOOKS = {
    renderReleaseData: () => {},
    findContentColumn: (card) => card,
};

export function registerCardRenderHooks(hooks) {
    Object.assign(CARD_RENDER_HOOKS, hooks);
}
