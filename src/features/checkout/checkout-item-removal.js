import { CHECKOUT_CSS } from "../../state.js";
import { markDebugState, parseJsonAttribute } from "../../utils/dom.js";
import { isCheckoutPage } from "../../utils/page.js";
import { cleanText, normalizedText } from "../../utils/text-format.js";
import {
    createCheckoutTracklistController,
    isCheckoutTracklistElement,
} from "./checkout-tracklist.js";

export { isCheckoutPage };

const CHECKOUT_STYLE_ID = "bcampx-checkout-styles";
const REMOVE_BUTTON_CLASS = "bcampx-checkout-remove";
const ERROR_BANNER_CLASS = "bcampx-checkout-error";
const SALE_ITEM_ID_ATTR = "data-bcampx-sale-item-id";
const ITEM_TITLE_ATTR = "data-bcampx-item-title";

const checkoutState = {
    initialized: false,
    controller: null,
};

export function extractOrderedCheckoutItems(blob) {
    const order = blob && typeof blob === "object" ? blob.order : null;
    if (!order || typeof order !== "object") {
        return [];
    }

    if (
        Array.isArray(order.address_ids) &&
        order.items_by_address &&
        typeof order.items_by_address === "object"
    ) {
        const ordered = [];
        for (const addressId of order.address_ids) {
            const key = addressId == null ? "" : String(addressId);
            const group = order.items_by_address[key];
            if (Array.isArray(group)) {
                ordered.push(...group);
            }
        }
        if (ordered.length > 0) {
            return ordered;
        }
    }

    return Array.isArray(order.items) ? order.items.slice() : [];
}

export function resolveCheckoutClientId(doc = document) {
    if (!doc || typeof doc.querySelector !== "function") {
        return "";
    }

    const script = doc.querySelector("script[data-client-id-and-key]");
    if (!script) {
        return "";
    }

    const raw = script.getAttribute("data-client-id-and-key");
    if (!raw) {
        return "";
    }

    try {
        const parsed = JSON.parse(raw);
        return typeof parsed === "string" ? cleanText(parsed) : "";
    } catch (_error) {
        return "";
    }
}

export function buildCartDeleteBody(
    saleItemId,
    { syncNum = 1, clientId = "", reqId = "" } = {},
) {
    const params = new URLSearchParams();
    params.set("req", "del");
    params.set("id", String(saleItemId));
    params.set("sync_num", String(syncNum));
    params.set("req_id", reqId ? String(reqId) : String(Math.random()));
    if (clientId) {
        params.set("client_id", String(clientId));
    }
    return params.toString();
}

export function resolveSafeReturnUrl(
    rawUrl,
    baseHref = window.location.href,
) {
    const trimmed = cleanText(rawUrl);
    if (!trimmed) {
        return "";
    }

    try {
        const base = new URL(baseHref);
        const target = new URL(trimmed, base);
        if (target.protocol === "https:") {
            return target.toString();
        }
        if (target.protocol === "http:" && base.protocol === "http:") {
            return target.toString();
        }
        return "";
    } catch (_error) {
        return "";
    }
}

function isSaleItemPresentInPayload(payload, saleItemId) {
    const items = payload && payload.cart_data && payload.cart_data.items;
    if (!Array.isArray(items)) {
        return false;
    }

    const targetId = Number(saleItemId);
    return items.some((item) => Number(item && item.id) === targetId);
}

function resolveRemainingCartItems(payload) {
    const cartData = payload && payload.cart_data;
    if (!cartData || typeof cartData !== "object") {
        return null;
    }

    if (Array.isArray(cartData.items)) {
        return cartData.items.length > 0;
    }

    if (cartData.is_default === true) {
        return false;
    }

    return null;
}

async function postCartDelete(
    saleItemId,
    { syncNum = 1, clientId = "", fetchImpl },
) {
    const response = await fetchImpl("/cart/cb", {
        method: "POST",
        credentials: "same-origin",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
        },
        body: buildCartDeleteBody(saleItemId, { syncNum, clientId }),
    });

    if (!response || !response.ok) {
        throw new Error(
            `Cart update failed (${response ? response.status : "network"}).`,
        );
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch (_error) {
        throw new Error("Invalid cart response.");
    }

    if (!payload || typeof payload !== "object" || payload.unexpected_error) {
        throw new Error("Bandcamp returned an unexpected cart error.");
    }

    return payload;
}

export async function deleteCheckoutCartItem(
    saleItemId,
    { fetchImpl = window.fetch.bind(window), clientId = "", syncNum = 1 } = {},
) {
    const numericId = Number(saleItemId);
    if (!Number.isFinite(numericId) || numericId <= 0) {
        throw new Error("Invalid cart item ID.");
    }

    const initialSyncNum =
        Number.isFinite(Number(syncNum)) && Number(syncNum) > 0
            ? Math.floor(Number(syncNum))
            : 1;
    let payload = await postCartDelete(numericId, {
        syncNum: initialSyncNum,
        clientId,
        fetchImpl,
    });

    if (isSaleItemPresentInPayload(payload, numericId)) {
        const nextSyncNum = Number(
            payload && payload.cart_data && payload.cart_data.sync_num,
        );
        if (
            Number.isFinite(nextSyncNum) &&
            nextSyncNum > 0 &&
            nextSyncNum !== initialSyncNum
        ) {
            payload = await postCartDelete(numericId, {
                syncNum: nextSyncNum,
                clientId,
                fetchImpl,
            });
        }
    }

    if (isSaleItemPresentInPayload(payload, numericId)) {
        throw new Error("Bandcamp did not remove the item from the cart.");
    }

    return {
        payload,
        hasRemainingItems: resolveRemainingCartItems(payload),
    };
}

function getPanelMatchSignature(panel) {
    const titleNode = Array.from(
        panel.querySelectorAll(".item-description > .title"),
    ).find((node) => !node.classList.contains("crowdfunding-item-heading"));
    const bandNode = panel.querySelector(".item-description .band");
    const title = normalizedText(titleNode).toLowerCase();
    const band = normalizedText(bandNode)
        .replace(/^by\s+/i, "")
        .toLowerCase();
    return { title, band };
}

function pairPanelsWithCheckoutItems(panels, orderedItems) {
    const validItems = orderedItems.filter(
        (item) =>
            item &&
            typeof item === "object" &&
            Number(item.sale_item_id) > 0,
    );
    if (!panels.length || !validItems.length) {
        return [];
    }

    if (panels.length === orderedItems.length) {
        return panels
            .map((panel, index) => ({
                panel,
                item: orderedItems[index],
            }))
            .filter(
                (pair) =>
                    pair.item && Number(pair.item.sale_item_id) > 0,
            );
    }

    const usedIndexes = new Set();
    const pairs = [];
    for (const panel of panels) {
        const signature = getPanelMatchSignature(panel);
        if (!signature.title) {
            continue;
        }
        const matchIndex = orderedItems.findIndex((item, index) => {
            if (usedIndexes.has(index) || !(Number(item && item.sale_item_id) > 0)) {
                return false;
            }
            const itemTitle = cleanText(item.item_title || "").toLowerCase();
            if (!itemTitle || itemTitle !== signature.title) {
                return false;
            }
            const itemCredit = cleanText(item.credit || "").toLowerCase();
            return !signature.band || !itemCredit || itemCredit === signature.band;
        });
        if (matchIndex !== -1) {
            usedIndexes.add(matchIndex);
            pairs.push({ panel, item: orderedItems[matchIndex] });
        }
    }
    return pairs;
}

function injectCheckoutStyles(doc = document) {
    if (!doc || !doc.head || !CHECKOUT_CSS || doc.getElementById(CHECKOUT_STYLE_ID)) {
        return;
    }

    const style = doc.createElement("style");
    style.id = CHECKOUT_STYLE_ID;
    style.textContent = CHECKOUT_CSS;
    doc.head.appendChild(style);
}

function createRemoveButton(item, doc = document) {
    const saleItemId = Number(item.sale_item_id);
    const title = cleanText(item.item_title || "");
    const button = doc.createElement("button");
    button.type = "button";
    button.className = REMOVE_BUTTON_CLASS;
    button.setAttribute(SALE_ITEM_ID_ATTR, String(saleItemId));
    if (title) {
        button.setAttribute(ITEM_TITLE_ATTR, title);
    }
    button.title = "Remove from cart";
    button.setAttribute(
        "aria-label",
        title ? `Remove ${title} from cart` : "Remove item from cart",
    );
    button.textContent = "\u00d7";
    return button;
}

export function syncCheckoutRemoveButtons(
    checkoutRoot,
    orderedItems,
    doc = document,
    onPairsSynced = null,
) {
    if (!checkoutRoot || !Array.isArray(orderedItems) || !orderedItems.length) {
        return 0;
    }

    const panels = Array.from(
        checkoutRoot.querySelectorAll(".order-recap li.order-entry-panel"),
    );
    const pairs = pairPanelsWithCheckoutItems(panels, orderedItems);
    let mountedCount = 0;

    for (const { panel, item } of pairs) {
        const saleItemId = String(Number(item.sale_item_id));
        const host = panel.querySelector(".flex-row") || panel;
        const existing = panel.querySelector(`button.${REMOVE_BUTTON_CLASS}`);
        if (existing) {
            if (existing.getAttribute(SALE_ITEM_ID_ATTR) === saleItemId) {
                mountedCount += 1;
                continue;
            }
            existing.remove();
        }

        host.appendChild(createRemoveButton(item, doc));
        mountedCount += 1;
    }

    if (typeof onPairsSynced === "function") {
        onPairsSynced(pairs);
    }

    return mountedCount;
}

function isInternalCheckoutMutation(mutations) {
    return mutations.every((mutation) => {
        if (isCheckoutTracklistElement(mutation.target)) {
            return true;
        }
        const nodes = [
            ...Array.from(mutation.addedNodes || []),
            ...Array.from(mutation.removedNodes || []),
        ];
        if (!nodes.length) {
            return false;
        }
        return nodes.every(
            (node) =>
                node &&
                node.nodeType === 1 &&
                node.classList &&
                (node.classList.contains(REMOVE_BUTTON_CLASS) ||
                    node.classList.contains(ERROR_BANNER_CLASS) ||
                    isCheckoutTracklistElement(node)),
        );
    });
}

function showCheckoutError(checkoutRoot, message, doc = document) {
    const recap = checkoutRoot.querySelector(".order-recap") || checkoutRoot;
    let banner = recap.querySelector(`.${ERROR_BANNER_CLASS}`);
    if (!banner) {
        banner = doc.createElement("div");
        banner.className = ERROR_BANNER_CLASS;
        banner.setAttribute("role", "alert");
        recap.prepend(banner);
    }
    banner.textContent = message;
}

function clearCheckoutError(checkoutRoot) {
    const banner = checkoutRoot.querySelector(`.${ERROR_BANNER_CLASS}`);
    if (banner) {
        banner.remove();
    }
}

export function mountCheckoutItemRemoval({
    doc = document,
    locationObj = window.location,
    fetchImpl = window.fetch.bind(window),
    reload = () => locationObj.reload(),
    navigate = (url) => locationObj.assign(url),
    ObserverCtor = typeof MutationObserver !== "undefined"
        ? MutationObserver
        : null,
    enableTracklist = true,
    tracklistOptions = {},
} = {}) {
    if (!isCheckoutPage(locationObj, doc)) {
        return null;
    }

    const checkoutRoot = doc.querySelector("#checkout[data-blob]");
    const blob = parseJsonAttribute(checkoutRoot, "data-blob");
    const orderedItems = extractOrderedCheckoutItems(blob);
    if (!checkoutRoot || !orderedItems.length) {
        return null;
    }

    injectCheckoutStyles(doc);
    let removing = false;
    const tracklistController = enableTracklist
        ? createCheckoutTracklistController({
              checkoutRoot,
              orderedItems,
              doc,
              fetchImpl,
              clientId: resolveCheckoutClientId(doc),
              ...tracklistOptions,
          })
        : null;

    const sync = () => {
        const count = syncCheckoutRemoveButtons(
            checkoutRoot,
            orderedItems,
            doc,
            tracklistController
                ? (pairs) => tracklistController.syncPanels(pairs)
                : null,
        );
        markDebugState("data-bcampx-checkout-items", String(count));
        return count;
    };

    sync();
    markDebugState("data-bcampx-checkout-state", "ready");

    let observer = null;
    if (typeof ObserverCtor === "function") {
        observer = new ObserverCtor((mutations) => {
            if (removing || isInternalCheckoutMutation(mutations)) {
                return;
            }
            sync();
        });
        observer.observe(checkoutRoot, { childList: true, subtree: true });
    }

    const handleClick = async (event) => {
        const target = event && event.target;
        const button =
            target && typeof target.closest === "function"
                ? target.closest(`button.${REMOVE_BUTTON_CLASS}`)
                : null;
        if (!button || !checkoutRoot.contains(button)) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        if (removing || button.disabled) {
            return;
        }

        const saleItemId = Number(button.getAttribute(SALE_ITEM_ID_ATTR));
        if (!Number.isFinite(saleItemId) || saleItemId <= 0) {
            return;
        }

        removing = true;
        clearCheckoutError(checkoutRoot);

        const allButtons = Array.from(
            checkoutRoot.querySelectorAll(`button.${REMOVE_BUTTON_CLASS}`),
        );
        allButtons.forEach((btn) => {
            btn.disabled = true;
        });

        const panel = button.closest("li.order-entry-panel");
        if (panel) {
            panel.classList.add("bcampx-checkout-removing");
        }
        button.textContent = "\u2026";
        markDebugState("data-bcampx-checkout-state", "removing");

        try {
            const clientId = resolveCheckoutClientId(doc);
            const knownSyncNum =
                tracklistController &&
                typeof tracklistController.getSyncNum === "function"
                    ? tracklistController.getSyncNum()
                    : 0;
            const result = await deleteCheckoutCartItem(saleItemId, {
                fetchImpl,
                clientId,
                syncNum: knownSyncNum > 0 ? knownSyncNum : 1,
            });
            markDebugState("data-bcampx-checkout-state", "removed");

            if (result.hasRemainingItems === false) {
                const returnUrl = resolveSafeReturnUrl(
                    blob && blob.return_url,
                    locationObj && locationObj.href,
                );
                if (returnUrl) {
                    navigate(returnUrl);
                    return;
                }
            }

            reload();
        } catch (_error) {
            removing = false;
            if (panel) {
                panel.classList.remove("bcampx-checkout-removing");
            }
            button.textContent = "\u00d7";
            allButtons.forEach((btn) => {
                btn.disabled = false;
            });
            showCheckoutError(
                checkoutRoot,
                "Could not remove this item from your cart. Please try again.",
                doc,
            );
            markDebugState("data-bcampx-checkout-state", "error");
        }
    };

    checkoutRoot.addEventListener("click", handleClick);

    return {
        sync,
        tracklistController,
        destroy() {
            checkoutRoot.removeEventListener("click", handleClick);
            if (observer) {
                observer.disconnect();
            }
            if (tracklistController) {
                tracklistController.destroy();
            }
        },
    };
}

export function setupCheckoutItemRemoval() {
    if (
        checkoutState.initialized ||
        window.top !== window ||
        !isCheckoutPage()
    ) {
        return;
    }

    const controller = mountCheckoutItemRemoval();
    if (controller) {
        checkoutState.initialized = true;
        checkoutState.controller = controller;
    }
}
