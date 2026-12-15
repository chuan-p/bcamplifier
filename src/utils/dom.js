import { STATE } from "../state.js";
import {
    buildSanitizedDescriptionFragment,
    cleanText,
    normalizedText,
} from "./text-format.js";

export function isPlainPrimaryClick(event) {
    return Boolean(
        event &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey,
    );
}

export function setTextInputValue(input, value) {
    const proto = Object.getPrototypeOf(input);
    const descriptor =
        proto && Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && typeof descriptor.set === "function") {
        descriptor.set.call(input, value);
    } else {
        input.value = value;
    }
}

function clearNodeMemo(node) {
    if (node && node.__bcampxMemo) {
        delete node.__bcampxMemo;
    }
}

export function clearNodeMemoDeep(root) {
    if (!(root instanceof Element)) {
        return;
    }

    clearNodeMemo(root);
    if (typeof root.querySelectorAll !== "function") {
        return;
    }

    root.querySelectorAll("*").forEach((node) => {
        clearNodeMemo(node);
    });
}

export function invalidateNodeMemoCache() {
    STATE.memoVersion += 1;
}

function findElementByText(root, selector, pattern) {
    return Array.from(root.querySelectorAll(selector)).find((node) =>
        pattern.test(normalizedText(node)),
    );
}

export function getMatchingRootOrDescendants(root, selector) {
    if (!root || typeof selector !== "string") {
        return [];
    }

    const matches = [];
    if (root instanceof Element && root.matches(selector)) {
        matches.push(root);
    }

    if (root.querySelectorAll) {
        matches.push(...Array.from(root.querySelectorAll(selector)));
    }

    return matches;
}

export function getNodeMemo(node) {
    if (!(node instanceof Element)) {
        return null;
    }

    if (
        !node.__bcampxMemo ||
        node.__bcampxMemo.__version !== STATE.memoVersion
    ) {
        node.__bcampxMemo = Object.create(null);
        node.__bcampxMemo.__version = STATE.memoVersion;
    }

    return node.__bcampxMemo;
}

export function findCachedElementByText(root, key, selector, pattern) {
    if (!(root instanceof Element) || !key) {
        return null;
    }

    const memo = getNodeMemo(root);
    if (memo && Object.prototype.hasOwnProperty.call(memo, key)) {
        return memo[key];
    }

    const result = findElementByText(root, selector, pattern) || null;
    if (memo) {
        memo[key] = result;
    }
    return result;
}

export function findCachedSelector(root, key, selector) {
    if (!(root instanceof Element) || !key || !selector) {
        return null;
    }

    const memo = getNodeMemo(root);
    if (memo && Object.prototype.hasOwnProperty.call(memo, key)) {
        return memo[key];
    }

    const result = root.querySelector(selector) || null;
    if (memo) {
        memo[key] = result;
    }
    return result;
}

export function el(tagName, props = null, ...children) {
    const node = document.createElement(tagName);
    if (typeof props === "string") {
        node.className = props;
    } else if (props && typeof props === "object") {
        for (const [key, value] of Object.entries(props)) {
            if (value === undefined || value === null) {
                continue;
            }
            if (key === "className") {
                node.className = value;
            } else if (key === "text") {
                node.textContent = String(value);
            } else if (key === "attrs" && typeof value === "object") {
                for (const [attr, attrVal] of Object.entries(value)) {
                    if (attrVal !== undefined && attrVal !== null) {
                        node.setAttribute(attr, String(attrVal));
                    }
                }
            } else if (key === "dataset" && typeof value === "object") {
                Object.assign(node.dataset, value);
            } else if (key === "on" && typeof value === "object") {
                for (const [eventName, handler] of Object.entries(value)) {
                    if (typeof handler === "function") {
                        node.addEventListener(eventName, handler);
                    }
                }
            } else {
                node[key] = value;
            }
        }
    }

    for (const child of children) {
        if (child !== undefined && child !== null && child !== false) {
            node.append(child);
        }
    }
    return node;
}

export function setTextContentIfChanged(node, text) {
    if (node && node.textContent !== text) {
        node.textContent = text;
    }
}

export function setAttributeIfChanged(node, name, value) {
    if (node && node.getAttribute(name) !== value) {
        node.setAttribute(name, value);
    }
}

export function setBooleanPropertyIfChanged(node, name, value) {
    if (!node) {
        return;
    }
    const next = Boolean(value);
    if (Boolean(node[name]) !== next) {
        node[name] = next;
    }
}

export function toggleClassIfChanged(node, className, active) {
    if (
        node &&
        node.classList &&
        node.classList.contains(className) !== Boolean(active)
    ) {
        node.classList.toggle(className, Boolean(active));
    }
}

export function extractDigitalBuyItemPrice(buyItem) {
    if (!buyItem) {
        return "";
    }

    const text = cleanText(buyItem.textContent || "");
    if (/name your price|free download|you own this/i.test(text)) {
        return "";
    }

    const basePrice = cleanText(
        buyItem.querySelector(".base-text-color")?.textContent || "",
    );
    if (!basePrice) {
        return "";
    }

    const match = basePrice.match(/(\d+(?:\.\d+)?)/);
    return match ? match[1] : "";
}

export function createDescriptionElement(data, className, tagName = "div") {
    if (!(data && (data.descriptionHtml || data.description))) {
        return null;
    }

    const description = el(tagName, className);
    renderDescriptionContent(description, data);
    return description;
}

export function createTrackListElement(tracks, className, renderItem) {
    const list = el("ol", className);
    (tracks || []).forEach((track, index) => {
        const item =
            typeof renderItem === "function"
                ? renderItem(track, index)
                : null;
        if (item instanceof Node) {
            list.append(item);
        }
    });
    return list;
}

function renderDescriptionContent(container, data) {
    const rawHtml = data && data.descriptionHtml ? data.descriptionHtml : "";
    if (rawHtml) {
        const fragment = buildSanitizedDescriptionFragment(
            rawHtml,
            container.ownerDocument || document,
        );
        if (fragment) {
            replaceElementChildren(container, [fragment]);
            return;
        }
    }

    container.textContent =
        data && data.description ? data.description : "";
}

export function normalizeDescriptionContent(container) {
    if (!container) {
        return;
    }

    Array.from(container.querySelectorAll("p")).forEach((paragraph) => {
        if (!cleanText(paragraph.textContent || "")) {
            paragraph.remove();
        }
    });

    Array.from(container.childNodes).forEach((node) => {
        if (
            node.nodeType === Node.TEXT_NODE &&
            !cleanText(node.textContent || "")
        ) {
            node.remove();
        }
    });
}

function replaceElementChildren(container, nodes = []) {
    if (!container) {
        return;
    }

    if (typeof container.replaceChildren === "function") {
        container.replaceChildren(...nodes);
        return;
    }

    while (container.firstChild) {
        container.removeChild(container.firstChild);
    }

    nodes.forEach((node) => {
        if (node) {
            container.appendChild(node);
        }
    });
}

export function markDebugState(name, value) {
    if (!document.documentElement || !name) {
        return;
    }

    document.documentElement.setAttribute(name, cleanText(value));
}

export function incrementDebugCounter(name) {
    if (!document.documentElement || !name) {
        return;
    }

    const current = Number(
        document.documentElement.getAttribute(name) || "0",
    );
    document.documentElement.setAttribute(
        name,
        String(Number.isFinite(current) ? current + 1 : 1),
    );
}

export function parseJsonAttribute(node, attr) {
    if (!node || !attr) {
        return null;
    }

    try {
        return JSON.parse(node.getAttribute(attr) || "null");
    } catch (_error) {
        return null;
    }
}

export function getParsedItemJson(node) {
    if (!(node instanceof Element)) {
        return null;
    }

    const holder = node.matches("[data-item-json]")
        ? node
        : node.querySelector("[data-item-json]");
    if (!(holder instanceof Element)) {
        return null;
    }

    const memo = getNodeMemo(holder);
    if (memo && Object.prototype.hasOwnProperty.call(memo, "parsedItemJson")) {
        return memo.parsedItemJson;
    }

    const parsed = parseJsonAttribute(holder, "data-item-json") || null;
    if (memo) {
        memo.parsedItemJson = parsed;
    }

    return parsed;
}

export function getCardArtUrl(card) {
    if (!card) {
        return "";
    }

    const selectors = [
        ".tralbum-wrapper-col1 .tralbum-art-large",
        ".tralbum-wrapper-col1 .tralbum-art-container img",
        ".tralbum-wrapper-col1 img",
        ".collection-item-art img",
        ".item-image img",
        ".art img",
        ".tralbum-art-large",
    ];

    let image = null;
    for (const selector of selectors) {
        image = card.querySelector(selector);
        if (image) {
            break;
        }
    }

    return image
        ? image.getAttribute("data-original") ||
              image.currentSrc ||
              image.src ||
              ""
        : "";
}
