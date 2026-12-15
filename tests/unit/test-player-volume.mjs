import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { PLAYER_VOLUME_KEY, STATE } from "../../src/state.js";
import { isCacheStorageKey } from "../../src/utils/storage.js";
import {
    bindAudioVolumePersistence,
    loadPersistedPlayerVolume,
    normalizePersistedVolume,
    subscribeToPlayerVolumeChanges,
} from "../../src/features/player/player-volume.js";

function createFakeHost(initialStorage = {}) {
    const store = new Map(Object.entries(initialStorage));
    const listeners = new Map();
    const writes = [];
    return {
        store,
        writes,
        api: {
            storageGet: async (key, fallback = null) =>
                store.has(key) ? store.get(key) : fallback,
            storageSet: async (key, value) => {
                writes.push({ key, value });
                store.set(key, value);
                return true;
            },
            subscribeStorageKey: (key, callback) => {
                if (!listeners.has(key)) {
                    listeners.set(key, new Set());
                }
                listeners.get(key).add(callback);
                return () => {
                    listeners.get(key)?.delete(callback);
                };
            },
        },
        emitRemoteChange(key, value) {
            store.set(key, value);
            listeners.get(key)?.forEach((cb) => cb(value));
        },
    };
}

test("player volume storage key is preserved when clearing cache", () => {
    assert.equal(isCacheStorageKey(PLAYER_VOLUME_KEY), false);
});

test("normalizePersistedVolume validates, clamps, and rejects zero or non-finite values", () => {
    assert.equal(normalizePersistedVolume(0.45), 0.45);
    assert.equal(normalizePersistedVolume(1.5), 1);
    assert.equal(normalizePersistedVolume("0.33333"), 0.333);
    assert.equal(normalizePersistedVolume({ volume: 0.6 }), 0.6);
    assert.equal(normalizePersistedVolume(0), null);
    assert.equal(normalizePersistedVolume(-0.2), null);
    assert.equal(normalizePersistedVolume(Number.NaN), null);
    assert.equal(normalizePersistedVolume(null), null);
    assert.equal(normalizePersistedVolume(""), null);
});

test("player volume restores across audio elements, persists changes, ignores zero, and syncs across tabs", async () => {
    const win = new Window({ url: "https://bandcamp.com/testfan/feed" });
    const prevHost = globalThis.__BCAMPX_HOST__;
    const prevUnsub = STATE.playerVolumeUnsubscribe;
    STATE.playerVolumeUnsubscribe = null;

    try {
        const fakeHost = createFakeHost({ [PLAYER_VOLUME_KEY]: 0.42 });
        globalThis.__BCAMPX_HOST__ = fakeHost.api;

        const audioA = win.document.createElement("audio");
        const audioB = win.document.createElement("audio");
        win.document.body.append(audioA, audioB);

        subscribeToPlayerVolumeChanges();
        await loadPersistedPlayerVolume();
        bindAudioVolumePersistence(audioA, { debounceMs: 0 });
        bindAudioVolumePersistence(audioB, { debounceMs: 0 });

        assert.equal(audioA.volume, 0.42);
        assert.equal(audioB.volume, 0.42);
        assert.equal(fakeHost.writes.length, 0);

        // User lowers volume on audioA -> persists and mirrors to audioB
        audioA.volume = 0.65;
        audioA.dispatchEvent(new win.Event("volumechange"));
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(fakeHost.store.get(PLAYER_VOLUME_KEY), 0.65);
        assert.equal(audioB.volume, 0.65);
        assert.equal(fakeHost.writes.length, 1);

        // Zero volume is not persisted so next page never starts silently broken
        audioA.volume = 0;
        audioA.dispatchEvent(new win.Event("volumechange"));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(fakeHost.store.get(PLAYER_VOLUME_KEY), 0.65);
        assert.equal(fakeHost.writes.length, 1);

        // Cross-tab update updates both audios without writing back
        fakeHost.emitRemoteChange(PLAYER_VOLUME_KEY, 0.3);
        assert.equal(audioA.volume, 0.3);
        assert.equal(audioB.volume, 0.3);
        assert.equal(fakeHost.writes.length, 1);
    } finally {
        if (typeof STATE.playerVolumeUnsubscribe === "function") {
            STATE.playerVolumeUnsubscribe();
        }
        STATE.playerVolumeUnsubscribe = prevUnsub;
        globalThis.__BCAMPX_HOST__ = prevHost;
        win.close();
    }
});
