import { seekAudioElement, toggleAudioMute } from "../player/player-shortcuts.js";

function getReleasePageAudio(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
        return null;
    }

    const audios = Array.from(doc.querySelectorAll("audio"));
    if (!audios.length) {
        return null;
    }

    return (
        audios.find((audio) => audio && !audio.paused) ||
        audios.find(
            (audio) =>
                audio &&
                (Boolean(audio.currentSrc || audio.src) ||
                    (Number.isFinite(Number(audio.duration)) &&
                        Number(audio.duration) > 0)),
        ) ||
        (typeof doc.querySelector === "function"
            ? doc.querySelector("body > audio")
            : null) ||
        audios[0]
    );
}

function isReleasePageNodeVisible(node) {
    let current = node;
    while (current && current.nodeType === 1) {
        if (
            current.hidden ||
            (current.classList && current.classList.contains("hiddenelem")) ||
            (current.style &&
                (current.style.display === "none" ||
                    current.style.visibility === "hidden"))
        ) {
            return false;
        }

        if (typeof getComputedStyle === "function") {
            try {
                const style = getComputedStyle(current);
                if (
                    style &&
                    (style.display === "none" || style.visibility === "hidden")
                ) {
                    return false;
                }
            } catch (_error) {}
        }

        current = current.parentElement;
    }

    return Boolean(node);
}

function isNodeExplicitlyDisabled(node) {
    if (!node) {
        return false;
    }

    if (
        node.disabled ||
        (node.classList && node.classList.contains("disabled")) ||
        (typeof node.getAttribute === "function" &&
            node.getAttribute("aria-disabled") === "true")
    ) {
        return true;
    }

    const interactiveAncestor =
        typeof node.closest === "function" ? node.closest("a, button") : null;
    if (interactiveAncestor && interactiveAncestor !== node) {
        return Boolean(
            interactiveAncestor.disabled ||
                (interactiveAncestor.classList &&
                    interactiveAncestor.classList.contains("disabled")) ||
                (typeof interactiveAncestor.getAttribute === "function" &&
                    interactiveAncestor.getAttribute("aria-disabled") ===
                        "true"),
        );
    }

    return false;
}

function isActionableReleaseControl(node) {
    if (!node || !isReleasePageNodeVisible(node) || isNodeExplicitlyDisabled(node)) {
        return false;
    }

    const interactiveAncestor =
        typeof node.closest === "function" ? node.closest("a, button") : null;
    if (
        interactiveAncestor &&
        interactiveAncestor !== node &&
        !isReleasePageNodeVisible(interactiveAncestor)
    ) {
        return false;
    }

    return true;
}

function findReleasePageWishlistControl(doc) {
    if (!doc || typeof doc.querySelector !== "function") {
        return null;
    }

    const collectRoot = doc.querySelector(
        "#collect-item, .collect-item, .tralbum-collect-controls, .tralbum-wrapper-collect-controls",
    );
    if (!collectRoot || typeof collectRoot.querySelectorAll !== "function") {
        return null;
    }

    for (const selector of [".wishlisted-msg", ".wishlist-msg"]) {
        const match = Array.from(collectRoot.querySelectorAll(selector)).find(
            isReleasePageNodeVisible,
        );
        if (match) {
            const innerClickable =
                typeof match.querySelector === "function"
                    ? match.querySelector("a, button")
                    : null;
            return innerClickable && isReleasePageNodeVisible(innerClickable)
                ? innerClickable
                : match;
        }
    }

    return (
        Array.from(
            collectRoot.querySelectorAll('a, button, [role="button"]'),
        ).find((node) => {
            if (!isActionableReleaseControl(node)) {
                return false;
            }
            const text = String(node.textContent || "").trim();
            return /wishlist/i.test(text) && !/collection|you own/i.test(text);
        }) || null
    );
}

function clickAdjacentReleaseTrackRow(doc, offset) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
        return false;
    }

    const rows = Array.from(
        doc.querySelectorAll("#track_table tr.track_row_view"),
    ).filter((row) =>
        Boolean(row.querySelector('a[role="button"], .play_status')),
    );
    if (rows.length <= 1) {
        return false;
    }

    const currentIndex = rows.findIndex(
        (row) => row.classList && row.classList.contains("current_track"),
    );
    const targetIndex =
        currentIndex < 0
            ? offset > 0
                ? 0
                : rows.length - 1
            : currentIndex + offset;
    if (targetIndex < 0 || targetIndex >= rows.length) {
        return false;
    }

    const button = rows[targetIndex].querySelector(
        'a[role="button"], .play_status',
    );
    if (!button || typeof button.click !== "function") {
        return false;
    }

    button.click();
    return true;
}

export function hasReleasePageShortcutTarget(doc = document) {
    if (!doc || typeof doc.querySelector !== "function") {
        return false;
    }

    return Boolean(
        doc.querySelector(".inline_player .playbutton, .inline_player") ||
            getReleasePageAudio(doc),
    );
}

export function executeReleasePageShortcutAction(action, doc = document) {
    if (!action || !action.type || !doc) {
        return false;
    }

    switch (action.type) {
        case "toggle-play": {
            const playControl =
                typeof doc.querySelector === "function"
                    ? doc.querySelector(".inline_player .playbutton") ||
                      doc.querySelector(
                          '.inline_player .play_cell a[role="button"], .inline_player .play_cell button',
                      )
                    : null;
            if (
                playControl &&
                isActionableReleaseControl(playControl) &&
                typeof playControl.click === "function"
            ) {
                playControl.click();
                return true;
            }

            const audio = getReleasePageAudio(doc);
            if (!audio) {
                return false;
            }
            if (audio.paused) {
                if (typeof audio.play === "function") {
                    Promise.resolve(audio.play()).catch(() => {});
                }
            } else if (typeof audio.pause === "function") {
                audio.pause();
            }
            return true;
        }
        case "seek":
            return seekAudioElement(getReleasePageAudio(doc), action.deltaSeconds);
        case "next-track":
        case "previous-track": {
            const isNext = action.type === "next-track";
            const button =
                typeof doc.querySelector === "function"
                    ? doc.querySelector(
                          isNext
                              ? ".inline_player .nextbutton"
                              : ".inline_player .prevbutton",
                      )
                    : null;
            if (button) {
                if (
                    isActionableReleaseControl(button) &&
                    typeof button.click === "function"
                ) {
                    button.click();
                    return true;
                }
                if (isNodeExplicitlyDisabled(button)) {
                    return false;
                }
            }
            return clickAdjacentReleaseTrackRow(doc, isNext ? 1 : -1);
        }
        case "toggle-mute":
            return toggleAudioMute(getReleasePageAudio(doc));
        case "toggle-wishlist": {
            const wishlistControl = findReleasePageWishlistControl(doc);
            if (!wishlistControl || typeof wishlistControl.click !== "function") {
                return false;
            }
            wishlistControl.click();
            return true;
        }
        case "scroll-to-active": {
            const target =
                typeof doc.querySelector === "function"
                    ? doc.querySelector(
                          "#track_table tr.track_row_view.current_track",
                      ) ||
                      doc.querySelector(".inline_player") ||
                      doc.querySelector("#trackInfoInner")
                    : null;
            if (!target || typeof target.scrollIntoView !== "function") {
                return false;
            }
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            return true;
        }
        default:
            return false;
    }
}
