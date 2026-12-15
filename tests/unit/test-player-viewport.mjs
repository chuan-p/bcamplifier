import test from "node:test";
import assert from "node:assert/strict";
import {
    computeCardScrollTargetY,
    computeSafeViewportBounds,
    computeTrackRowScrollTargetY,
    createAutoFollowTracker,
    doesCardNeedScroll,
    isRectFullyInSafeViewport,
    isRectVisibleInSafeViewport,
} from "../../src/features/player/player-viewport.js";

test("computeSafeViewportBounds respects top chrome, bottom player, and gap", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 900,
        topChromeBottom: 64,
        bottomChromeTop: 730,
        gap: 16,
    });

    assert.equal(safe.safeTop, 80);
    assert.equal(safe.safeBottom, 714);
    assert.equal(safe.safeHeight, 634);
});

test("computeSafeViewportBounds degrades cleanly on very small viewports", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 200,
        topChromeBottom: 60,
        bottomChromeTop: 120,
        gap: 16,
    });

    assert.ok(safe.safeTop >= 60);
    assert.ok(safe.safeBottom <= 120);
    assert.ok(safe.safeBottom > safe.safeTop);
});

test("visibility helpers distinguish partial safe overlap vs full safe visibility", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 900,
        topChromeBottom: 64,
        bottomChromeTop: 720,
        gap: 16,
    });
    // safeTop = 80, safeBottom = 704

    // Card fully inside safe area
    const fullCard = { top: 150, bottom: 450, height: 300 };
    assert.equal(isRectVisibleInSafeViewport(fullCard, safe), true);
    assert.equal(isRectFullyInSafeViewport(fullCard, safe), true);

    // Card half covered by bottom player -> visible as previous card, NOT fully visible
    const partiallyCovered = { top: 550, bottom: 850, height: 300 };
    assert.equal(isRectVisibleInSafeViewport(partiallyCovered, safe), true);
    assert.equal(isRectFullyInSafeViewport(partiallyCovered, safe), false);

    // Card completely hidden behind bottom player
    const hiddenBehindPlayer = { top: 720, bottom: 980, height: 260 };
    assert.equal(isRectVisibleInSafeViewport(hiddenBehindPlayer, safe), false);
    assert.equal(isRectFullyInSafeViewport(hiddenBehindPlayer, safe), false);

    // Card completely scrolled above sticky top bar
    const hiddenAboveTopBar = { top: -250, bottom: 60, height: 310 };
    assert.equal(isRectVisibleInSafeViewport(hiddenAboveTopBar, safe), false);
});

test("computeCardScrollTargetY centers regular cards inside safe viewport", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 900,
        topChromeBottom: 64,
        bottomChromeTop: 736,
        gap: 16,
    });
    // safeTop = 80, safeBottom = 720, safeCenter = 400, safeHeight = 640

    const targetY = computeCardScrollTargetY({
        cardRect: { top: 800, bottom: 1100, height: 300 },
        scrollY: 500,
        safeViewport: safe,
        maxScrollY: 5000,
    });

    // cardDocTop = 1300, cardDocBottom = 1600, cardCenter = 1450
    // targetY = 1450 - 400 = 1050
    // After scroll: card top = 250 (>= 80), card bottom = 550 (<= 720)
    assert.equal(targetY, 1050);
    assert.ok(1300 - targetY >= safe.safeTop);
    assert.ok(1600 - targetY <= safe.safeBottom);
});

test("computeCardScrollTargetY aligns tall cards to top unless active track is behind player", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 800,
        topChromeBottom: 64,
        bottomChromeTop: 636,
        gap: 16,
    });
    // safeTop = 80, safeBottom = 620, safeHeight = 540, safeCenter = 350

    // Tall card (height 900 > 540) with track 1 near top: should align card top to safeTop
    const topTrackTargetY = computeCardScrollTargetY({
        cardRect: { top: 400, bottom: 1300, height: 900 },
        trackRect: { top: 520, bottom: 550, height: 30 },
        scrollY: 1000,
        safeViewport: safe,
        maxScrollY: 5000,
    });
    // cardDocTop = 1400 -> 1400 - 80 = 1320
    assert.equal(topTrackTargetY, 1320);

    // Same tall card with track 20 near bottom: aligning card top would put track at 820 > 620,
    // so scroll adjusts down to keep active track centered while clamped to card bottom above safeBottom
    const bottomTrackTargetY = computeCardScrollTargetY({
        cardRect: { top: 400, bottom: 1300, height: 900 },
        trackRect: { top: 1140, bottom: 1170, height: 30 },
        scrollY: 1000,
        safeViewport: safe,
        maxScrollY: 5000,
    });
    // cardDocBottom = 2300, maxCardScroll = 2300 - 620 = 1680
    // trackDocCenter = 2155, trackCenter - safeCenter = 1805 -> clamped to 1680
    assert.equal(bottomTrackTargetY, 1680);
    assert.ok(2140 - bottomTrackTargetY >= safe.safeTop);
    assert.ok(2170 - bottomTrackTargetY <= safe.safeBottom);
});

test("computeTrackRowScrollTargetY returns null if track visible and adjusts gently if obscured", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 800,
        topChromeBottom: 64,
        bottomChromeTop: 636,
        gap: 16,
    });
    // safeTop = 80, safeBottom = 620, safeHeight = 540

    // Already inside safe viewport -> no scroll
    assert.equal(
        computeTrackRowScrollTargetY({
            cardRect: { top: 80, bottom: 980, height: 900 },
            trackRect: { top: 300, bottom: 330, height: 30 },
            scrollY: 500,
            safeViewport: safe,
            maxScrollY: 3000,
        }),
        null,
    );

    // Track fell below bottom player in a tall card -> scroll down to uncover with margin
    const downTargetY = computeTrackRowScrollTargetY({
        cardRect: { top: 80, bottom: 980, height: 900 },
        trackRect: { top: 640, bottom: 670, height: 30 },
        scrollY: 500,
        safeViewport: safe,
        maxScrollY: 3000,
    });
    // trackDocBottom = 1170, safeBottom - 24 = 596 -> targetY = 574
    assert.equal(downTargetY, 574);
    assert.ok(1140 - downTargetY >= safe.safeTop);
    assert.ok(1170 - downTargetY <= safe.safeBottom);

    // Track rose above top bar in a tall card -> scroll up to uncover with margin
    const upTargetY = computeTrackRowScrollTargetY({
        cardRect: { top: -300, bottom: 600, height: 900 },
        trackRect: { top: 40, bottom: 70, height: 30 },
        scrollY: 500,
        safeViewport: safe,
        maxScrollY: 3000,
    });
    // trackDocTop = 540, safeTop + 24 = 104 -> targetY = 436
    assert.equal(upTargetY, 436);
    assert.ok(540 - upTargetY >= safe.safeTop);
    assert.ok(570 - upTargetY <= safe.safeBottom);
});

test("doesCardNeedScroll triggers when regular card is partially clipped by player", () => {
    const safe = computeSafeViewportBounds({
        viewportHeight: 800,
        topChromeBottom: 64,
        bottomChromeTop: 636,
        gap: 16,
    });

    assert.equal(
        doesCardNeedScroll({
            cardRect: { top: 120, bottom: 420, height: 300 },
            safeViewport: safe,
        }),
        false,
    );
    assert.equal(
        doesCardNeedScroll({
            cardRect: { top: 450, bottom: 750, height: 300 },
            safeViewport: safe,
        }),
        true,
    );
});

test("createAutoFollowTracker tracks chained scrolls within the active window and bounds", () => {
    const tracker = createAutoFollowTracker(1200);
    const cardA = { id: "a" };
    const cardB = { id: "b" };

    tracker.record(cardA, 200, 800, 1000);
    assert.equal(tracker.isChained(cardA, 500, 1500), true);
    assert.equal(tracker.isChained(cardB, 500, 1500), false);
    // Scrolled well past the expected range -> user scrolled away manually
    assert.equal(tracker.isChained(cardA, 1200, 1500), false);
    // Window expired
    assert.equal(tracker.isChained(cardA, 500, 2300), false);

    // Pending target (null) keeps chain active until window expires
    tracker.record(cardA, 200, null, 3000);
    assert.equal(tracker.isChained(cardA, 9999, 3500), true);
});
