import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
    createPlayerShortcutKeydownHandler,
    resolvePlayerShortcutAction,
    seekAudioElement,
    toggleAudioMute,
} from "../../src/features/player/player-shortcuts.js";
import {
    executeReleasePageShortcutAction,
    hasReleasePageShortcutTarget,
} from "../../src/features/release/release-page-shortcuts.js";

function makeElement(tagName, attrs = {}, props = {}) {
    return {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        isContentEditable: false,
        hasAttribute(name) {
            return Object.prototype.hasOwnProperty.call(attrs, name);
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(attrs, name)
                ? attrs[name]
                : null;
        },
        ...props,
    };
}

function makeKeyEvent(overrides = {}) {
    let prevented = false;
    return {
        key: "",
        code: "",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 0,
        target: makeElement("body"),
        preventDefault() {
            prevented = true;
            this.defaultPrevented = true;
        },
        get wasPrevented() {
            return prevented;
        },
        ...overrides,
    };
}

test("maps playback, navigation, seek, and utility keys", () => {
    const active = { enabled: true, hasActiveTrack: true };

    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: " ", code: "Space" }), active),
        { type: "toggle-play" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j" }), active),
        { type: "next-track" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "k" }), active),
        { type: "previous-track" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "J", shiftKey: true }), active),
        { type: "next-release" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "K", shiftKey: true }), active),
        { type: "previous-release" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "]" }), active),
        { type: "next-release" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "[" }), active),
        { type: "previous-release" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "ArrowLeft" }), active),
        { type: "seek", deltaSeconds: -10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "ArrowRight" }), active),
        { type: "seek", deltaSeconds: 10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "h" }), active),
        { type: "seek", deltaSeconds: -10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "l" }), active),
        { type: "seek", deltaSeconds: 10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "ArrowLeft", shiftKey: true }),
            active,
        ),
        { type: "seek", deltaSeconds: -30 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "ArrowRight", shiftKey: true }),
            active,
        ),
        { type: "seek", deltaSeconds: 30 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "H", code: "KeyH", shiftKey: true }),
            active,
        ),
        { type: "seek", deltaSeconds: -30 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "L", code: "KeyL", shiftKey: true }),
            active,
        ),
        { type: "seek", deltaSeconds: 30 },
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "," }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "." }), active),
        null,
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "w" }), active),
        { type: "toggle-wishlist" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "g" }), active),
        { type: "scroll-to-active" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "m" }), active),
        { type: "toggle-mute" },
    );
    // French AZERTY puts 'm' on physical Semicolon
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "m", code: "Semicolon" }),
            active,
        ),
        { type: "toggle-mute" },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "o" }), active),
        { type: "open-release" },
    );
});

test("ignores shortcuts when disabled, inactive, composing, modified, or repeating", () => {
    const active = { enabled: true, hasActiveTrack: true };

    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j" }), {
            enabled: false,
            hasActiveTrack: true,
        }),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: " " }), {
            enabled: true,
            hasActiveTrack: false,
        }),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j", ctrlKey: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "m", metaKey: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "o", altKey: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "w", shiftKey: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j", isComposing: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j", repeat: true }), active),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: " ", code: "Space", repeat: true }),
            active,
        ),
        null,
    );
    // Holding ArrowLeft/ArrowRight or H/L is allowed for continuous seeking.
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "ArrowRight", repeat: true }),
            active,
        ),
        { type: "seek", deltaSeconds: 10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "ArrowLeft", repeat: true }),
            active,
        ),
        { type: "seek", deltaSeconds: -10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "l", repeat: true }),
            active,
        ),
        { type: "seek", deltaSeconds: 10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "h", repeat: true }),
            active,
        ),
        { type: "seek", deltaSeconds: -10 },
    );
});

test("ignores editable fields and avoids double-handling focused controls/audio", () => {
    const active = { enabled: true, hasActiveTrack: true };

    for (const target of [
        makeElement("input"),
        makeElement("textarea"),
        makeElement("select"),
        makeElement("div", { contenteditable: "true" }),
        makeElement("div", {}, { isContentEditable: true }),
    ]) {
        assert.equal(
            resolvePlayerShortcutAction(makeKeyEvent({ key: "j", target }), active),
            null,
        );
    }

    // Space and Enter must not hijack focused buttons, links, or <audio> controls.
    for (const target of [
        makeElement("button"),
        makeElement("a", { href: "https://example.bandcamp.com" }),
        makeElement("audio"),
    ]) {
        assert.equal(
            resolvePlayerShortcutAction(
                makeKeyEvent({ key: " ", code: "Space", target }),
                active,
            ),
            null,
        );
        assert.equal(
            resolvePlayerShortcutAction(
                makeKeyEvent({ key: "Enter", code: "Enter", target }),
                {
                    ...active,
                    bindings: { "toggle-play": ["Enter"] },
                },
            ),
            null,
        );
    }

    // Arrow seek keys must not double-seek when native <audio> is focused, while H/L still work.
    const shadowHost = makeElement("div");
    const audioEl = makeElement("audio");
    assert.equal(
        resolvePlayerShortcutAction(
            makeKeyEvent({
                key: "ArrowRight",
                target: shadowHost,
                composedPath: () => [audioEl, shadowHost],
            }),
            active,
        ),
        null,
    );
    assert.equal(
        resolvePlayerShortcutAction(
            makeKeyEvent({
                key: "ArrowLeft",
                shiftKey: true,
                target: audioEl,
            }),
            active,
        ),
        null,
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({
                key: "l",
                target: shadowHost,
                composedPath: () => [audioEl, shadowHost],
            }),
            active,
        ),
        { type: "seek", deltaSeconds: 10 },
    );

    // Non-space shortcuts like J still work when a button is focused.
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "j", target: makeElement("button") }),
            active,
        ),
        { type: "next-track" },
    );
});

test("keydown handler dispatches and calls preventDefault only when handled", () => {
    const received = [];
    const handler = createPlayerShortcutKeydownHandler({
        isEnabled: () => true,
        hasActiveTrack: () => true,
        onAction(action) {
            received.push(action);
            return action.type !== "toggle-wishlist";
        },
    });

    const playEvent = makeKeyEvent({ key: " ", code: "Space" });
    handler(playEvent);
    assert.equal(playEvent.wasPrevented, true);

    const wishEvent = makeKeyEvent({ key: "w" });
    handler(wishEvent);
    assert.equal(wishEvent.wasPrevented, false);

    const noopEvent = makeKeyEvent({ key: "x" });
    handler(noopEvent);
    assert.equal(noopEvent.wasPrevented, false);

    assert.deepEqual(received, [
        { type: "toggle-play" },
        { type: "toggle-wishlist" },
    ]);
});

test("release page shortcuts control native inline player, audio, wishlist, and scroll", () => {
    const win = new Window({ url: "https://artist.bandcamp.com/album/demo" });
    const doc = win.document;
    doc.body.innerHTML = `
        <div class="inline_player">
            <table>
                <tr>
                    <td class="play_cell"><a role="button"><div class="playbutton"></div></a></td>
                    <td class="prev_cell"><a role="button"><div class="prevbutton disabled"></div></a></td>
                    <td class="next_cell"><a role="button"><div class="nextbutton"></div></a></td>
                </tr>
            </table>
        </div>
        <ul id="collect-item">
            <li class="wishlist-msg"><a href="#">Wishlist</a></li>
            <li class="wishlisted-msg" style="display: none"><a href="#">In Wishlist</a></li>
        </ul>
        <table id="track_table">
            <tr class="track_row_view current_track"><td><a role="button">Track 1</a></td></tr>
            <tr class="track_row_view"><td><a role="button">Track 2</a></td></tr>
        </table>
        <audio src="https://audio.example/track1.mp3"></audio>
    `;

    const audio = doc.querySelector("audio");
    Object.defineProperty(audio, "duration", { value: 120, configurable: true });
    audio.currentTime = 25;

    const clicks = [];
    doc.querySelector(".playbutton").addEventListener("click", () => clicks.push("play"));
    doc.querySelector(".prevbutton").addEventListener("click", () => clicks.push("prev"));
    doc.querySelector(".nextbutton").addEventListener("click", () => clicks.push("next"));
    doc.querySelector(".wishlist-msg a").addEventListener("click", () => clicks.push("wishlist"));

    let scrolledTo = null;
    doc.querySelector(".current_track").scrollIntoView = (opts) => {
        scrolledTo = opts;
    };

    assert.equal(hasReleasePageShortcutTarget(doc), true);

    assert.equal(executeReleasePageShortcutAction({ type: "toggle-play" }, doc), true);
    assert.equal(executeReleasePageShortcutAction({ type: "next-track" }, doc), true);
    // Disabled prevbutton should not fire.
    assert.equal(executeReleasePageShortcutAction({ type: "previous-track" }, doc), false);

    assert.equal(
        executeReleasePageShortcutAction({ type: "seek", deltaSeconds: 10 }, doc),
        true,
    );
    assert.equal(audio.currentTime, 35);
    assert.equal(
        executeReleasePageShortcutAction({ type: "seek", deltaSeconds: -30 }, doc),
        true,
    );
    assert.equal(audio.currentTime, 5);

    assert.equal(executeReleasePageShortcutAction({ type: "toggle-mute" }, doc), true);
    assert.equal(audio.muted, true);

    assert.equal(executeReleasePageShortcutAction({ type: "toggle-wishlist" }, doc), true);
    assert.equal(executeReleasePageShortcutAction({ type: "scroll-to-active" }, doc), true);
    assert.deepEqual(scrolledTo, { behavior: "smooth", block: "center" });

    // Multi-release actions are clean no-ops on a single release page.
    assert.equal(executeReleasePageShortcutAction({ type: "next-release" }, doc), false);
    assert.equal(executeReleasePageShortcutAction({ type: "previous-release" }, doc), false);
    assert.equal(executeReleasePageShortcutAction({ type: "open-release" }, doc), false);

    assert.deepEqual(clicks, ["play", "next", "wishlist"]);
});

test("release page falls back to track table when next/prev buttons are hidden, and skips single-track pages", () => {
    const win = new Window({ url: "https://artist.bandcamp.com/album/demo" });
    const doc = win.document;
    doc.body.innerHTML = `
        <div class="inline_player">
            <a role="button"><div class="nextbutton hiddenelem"></div></a>
            <a role="button"><div class="prevbutton hiddenelem"></div></a>
        </div>
        <table id="track_table">
            <tr class="track_row_view current_track"><td><a role="button">Track 1</a></td></tr>
            <tr class="track_row_view"><td><a role="button">Track 2</a></td></tr>
        </table>
    `;

    const clicked = [];
    const buttons = doc.querySelectorAll("#track_table a[role='button']");
    buttons[0].addEventListener("click", () => clicked.push("t1"));
    buttons[1].addEventListener("click", () => clicked.push("t2"));

    assert.equal(executeReleasePageShortcutAction({ type: "next-track" }, doc), true);
    assert.deepEqual(clicked, ["t2"]);

    // Single-track release should not click the lone track again on J/K.
    doc.querySelectorAll("#track_table tr")[1].remove();
    assert.equal(executeReleasePageShortcutAction({ type: "next-track" }, doc), false);
    assert.equal(executeReleasePageShortcutAction({ type: "previous-track" }, doc), false);
});

test("shared audio helpers clamp seeks, reject unloaded media, and toggle mute", () => {
    assert.equal(seekAudioElement(null, 10), false);
    assert.equal(
        seekAudioElement({ currentTime: 0, duration: Number.NaN, readyState: 0, src: "" }, 10),
        false,
    );

    const audio = { currentTime: 95, duration: 100, readyState: 2, muted: false };
    assert.equal(seekAudioElement(audio, 10), true);
    assert.equal(audio.currentTime, 100);
    assert.equal(seekAudioElement(audio, -200), true);
    assert.equal(audio.currentTime, 0);

    assert.equal(toggleAudioMute(audio), true);
    assert.equal(audio.muted, true);
    assert.equal(toggleAudioMute(null), false);
});

test("supports custom user shortcut bindings and unbound actions", () => {
    const customBindings = {
        "next-track": ["n"],
        "previous-track": ["p"],
        "seek-forward": ["ArrowRight"],
        "toggle-mute": ["Alt+m"],
        "open-release": [],
    };
    const ctx = {
        enabled: true,
        hasActiveTrack: true,
        bindings: customBindings,
    };

    assert.deepEqual(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "n" }), ctx),
        { type: "next-track" },
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "j" }), ctx),
        null,
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "ArrowRight", repeat: true }),
            ctx,
        ),
        { type: "seek", deltaSeconds: 10 },
    );
    assert.deepEqual(
        resolvePlayerShortcutAction(
            makeKeyEvent({ key: "m", code: "KeyM", altKey: true }),
            ctx,
        ),
        { type: "toggle-mute" },
    );
    assert.equal(
        resolvePlayerShortcutAction(makeKeyEvent({ key: "o" }), ctx),
        null,
    );

    const received = [];
    const handler = createPlayerShortcutKeydownHandler({
        isEnabled: () => true,
        hasActiveTrack: () => true,
        getBindings: () => customBindings,
        onAction(action) {
            received.push(action);
            return true;
        },
    });
    const event = makeKeyEvent({ key: "p" });
    handler(event);
    assert.equal(event.wasPrevented, true);
    assert.deepEqual(received, [{ type: "previous-track" }]);
});
