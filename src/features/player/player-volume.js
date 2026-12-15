import { PLAYER_VOLUME_KEY, STATE } from "../../state.js";
import { getExternalHostApi } from "../../utils/host-bridge.js";
import { storageGet, storageSet } from "../../utils/storage.js";

const VOLUME_PERSIST_DEBOUNCE_MS = 150;
const VOLUME_EPSILON = 0.001;

const volumeRuntime = {
    loaded: false,
    loadingPromise: null,
    persistedVolume: null,
    pendingVolume: null,
    saveTimer: 0,
    trackedAudios: new Set(),
    boundAudios: new WeakSet(),
    applyingAudios: new WeakSet(),
    pagehideBound: false,
};

export function normalizePersistedVolume(value) {
    const raw =
        value && typeof value === "object" && "volume" in value
            ? value.volume
            : value;
    if (raw === null || raw === undefined || raw === "") {
        return null;
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) {
        return null;
    }
    const clamped = Math.min(1, numeric);
    return Math.round(clamped * 1000) / 1000;
}

function pruneTrackedAudios() {
    for (const audio of volumeRuntime.trackedAudios) {
        if (!audio || typeof audio !== "object") {
            volumeRuntime.trackedAudios.delete(audio);
            continue;
        }
        if (
            typeof audio.isConnected === "boolean" &&
            !audio.isConnected &&
            volumeRuntime.trackedAudios.size > 4
        ) {
            volumeRuntime.trackedAudios.delete(audio);
        }
    }
}

function applyVolumeToAudio(audio, volume) {
    if (!audio || volume === null) {
        return false;
    }
    const current = Number(audio.volume);
    if (Number.isFinite(current) && Math.abs(current - volume) <= VOLUME_EPSILON) {
        return false;
    }
    volumeRuntime.applyingAudios.add(audio);
    try {
        audio.volume = volume;
        return true;
    } catch (_error) {
        return false;
    } finally {
        volumeRuntime.applyingAudios.delete(audio);
    }
}

function applyVolumeToTrackedAudios(volume) {
    if (volume === null) {
        return;
    }
    pruneTrackedAudios();
    volumeRuntime.trackedAudios.forEach((audio) => {
        applyVolumeToAudio(audio, volume);
    });
}

function flushPendingVolume() {
    if (volumeRuntime.saveTimer) {
        clearTimeout(volumeRuntime.saveTimer);
        volumeRuntime.saveTimer = 0;
    }
    const toSave = volumeRuntime.pendingVolume;
    volumeRuntime.pendingVolume = null;
    if (toSave !== null) {
        void storageSet(PLAYER_VOLUME_KEY, toSave);
    }
}

function bindPagehideFlush() {
    if (volumeRuntime.pagehideBound || typeof window === "undefined") {
        return;
    }
    volumeRuntime.pagehideBound = true;
    window.addEventListener("pagehide", flushPendingVolume);
}

function schedulePersistVolume(volume, debounceMs = VOLUME_PERSIST_DEBOUNCE_MS) {
    volumeRuntime.persistedVolume = volume;
    volumeRuntime.pendingVolume = volume;
    bindPagehideFlush();
    if (volumeRuntime.saveTimer) {
        clearTimeout(volumeRuntime.saveTimer);
        volumeRuntime.saveTimer = 0;
    }
    const delay = Math.max(0, Number(debounceMs) || 0);
    if (delay === 0) {
        flushPendingVolume();
        return;
    }
    volumeRuntime.saveTimer = setTimeout(flushPendingVolume, delay);
}

export function loadPersistedPlayerVolume() {
    if (volumeRuntime.loadingPromise) {
        return volumeRuntime.loadingPromise;
    }

    const request = Promise.resolve(storageGet(PLAYER_VOLUME_KEY, null))
        .then((stored) => {
            const normalized = normalizePersistedVolume(stored);
            volumeRuntime.loaded = true;
            if (volumeRuntime.pendingVolume === null && normalized !== null) {
                volumeRuntime.persistedVolume = normalized;
                applyVolumeToTrackedAudios(normalized);
            }
            return volumeRuntime.persistedVolume;
        })
        .catch(() => {
            volumeRuntime.loaded = true;
            return volumeRuntime.persistedVolume;
        })
        .finally(() => {
            if (volumeRuntime.loadingPromise === request) {
                volumeRuntime.loadingPromise = null;
            }
        });

    volumeRuntime.loadingPromise = request;
    return request;
}

export function subscribeToPlayerVolumeChanges() {
    if (STATE.playerVolumeUnsubscribe) {
        return;
    }

    const handleValue = (nextValue) => {
        const normalized = normalizePersistedVolume(nextValue);
        if (normalized === null) {
            return;
        }
        volumeRuntime.loaded = true;
        volumeRuntime.persistedVolume = normalized;
        applyVolumeToTrackedAudios(normalized);
    };

    const host = getExternalHostApi();
    if (host && typeof host.subscribeStorageKey === "function") {
        STATE.playerVolumeUnsubscribe = host.subscribeStorageKey(
            PLAYER_VOLUME_KEY,
            handleValue,
        );
        return;
    }

    try {
        if (typeof GM_addValueChangeListener === "function") {
            const listenerId = GM_addValueChangeListener(
                PLAYER_VOLUME_KEY,
                (_key, _oldValue, newValue, remote) => {
                    if (remote !== false) {
                        handleValue(newValue);
                    }
                },
            );
            STATE.playerVolumeUnsubscribe = () => {
                if (typeof GM_removeValueChangeListener === "function") {
                    GM_removeValueChangeListener(listenerId);
                }
            };
        }
    } catch (_error) {}
}

export function bindAudioVolumePersistence(
    audio,
    { debounceMs = VOLUME_PERSIST_DEBOUNCE_MS } = {},
) {
    if (!audio || typeof audio.addEventListener !== "function") {
        return;
    }

    subscribeToPlayerVolumeChanges();
    volumeRuntime.trackedAudios.add(audio);

    if (volumeRuntime.persistedVolume !== null) {
        applyVolumeToAudio(audio, volumeRuntime.persistedVolume);
    } else if (!volumeRuntime.loaded) {
        void loadPersistedPlayerVolume();
    }

    if (volumeRuntime.boundAudios.has(audio)) {
        return;
    }
    volumeRuntime.boundAudios.add(audio);

    audio.addEventListener("volumechange", () => {
        if (volumeRuntime.applyingAudios.has(audio)) {
            return;
        }
        const normalized = normalizePersistedVolume(audio.volume);
        if (normalized === null) {
            return;
        }
        if (
            volumeRuntime.persistedVolume !== null &&
            Math.abs(volumeRuntime.persistedVolume - normalized) <= VOLUME_EPSILON
        ) {
            return;
        }
        applyVolumeToTrackedAudios(normalized);
        schedulePersistVolume(normalized, debounceMs);
    });
}
