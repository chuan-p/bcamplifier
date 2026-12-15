const SVG_NS = "http://www.w3.org/2000/svg";

const strokeBase = (width = "1.6", extra = {}) => ({
    fill: "none",
    stroke: "currentColor",
    "stroke-width": width,
    ...extra,
});

const path = (d, attributes) => ({ tagName: "path", attributes: { d, ...attributes } });
const circle = (cx, cy, r, attributes) => ({
    tagName: "circle",
    attributes: { cx, cy, r, ...attributes },
});
const rect = (x, y, width, height, rx, attributes) => ({
    tagName: "rect",
    attributes: { x, y, width, height, rx, ...attributes },
});
const icon = (children, viewBox = "0 0 20 20") => ({ viewBox, children });

const HEART_PATH =
    "M10 16.4 3.7 10.5A3.9 3.9 0 0 1 9.2 4.9L10 5.7l.8-.8a3.9 3.9 0 0 1 5.5 5.6L10 16.4Z";
const ROUND = { "stroke-linecap": "round" };
const ROUND_JOIN = { "stroke-linecap": "round", "stroke-linejoin": "round" };
const SLIDER_KNOB = { fill: "#fbfcfd", stroke: "currentColor", "stroke-width": "1.6" };

export const PLAYER_ICON_DEFINITIONS = {
    favorite: icon([
        path(HEART_PATH, strokeBase("1.7", { class: "bcampx-player-favorite-outline", ...ROUND_JOIN })),
        path(HEART_PATH, { class: "bcampx-player-favorite-fill", fill: "currentColor" }),
    ]),
    open: icon([
        path("M7 13 13 7", strokeBase("1.8", ROUND)),
        path("M8.2 6.8H14v5.8", strokeBase("1.8", ROUND_JOIN)),
    ]),
    settings: icon([
        circle("10", "4.75", "1.55", { fill: "currentColor" }),
        circle("10", "10", "1.55", { fill: "currentColor" }),
        circle("10", "15.25", "1.55", { fill: "currentColor" }),
    ]),
    close: icon([
        path("M5.5 5.5 14.5 14.5M14.5 5.5 5.5 14.5", strokeBase("1.8", ROUND)),
    ]),
    utility: icon([
        path("M3.5 6h13M3.5 10h13M3.5 14h13", strokeBase("1.6", ROUND)),
        circle("7.5", "6", "1.9", SLIDER_KNOB),
        circle("12.5", "10", "1.9", SLIDER_KNOB),
        circle("8.5", "14", "1.9", SLIDER_KNOB),
    ]),
    appearance: icon([
        rect("3", "3.75", "14", "12.5", "2.5", strokeBase("1.6")),
        path("M3.5 11.5h13", strokeBase("1.5")),
        circle("6.5", "14", "0.9", { fill: "currentColor" }),
        path("M9.5 14h4.5", strokeBase("1.5", ROUND)),
    ]),
    keyboard: icon([
        rect("2.75", "4.75", "14.5", "10.5", "2.2", strokeBase("1.6")),
        path("M5.75 8.25h1.5M9.25 8.25h1.5M12.75 8.25h1.5M6.75 11.75h6.5", strokeBase("1.6", ROUND)),
    ]),
    credit: icon([
        circle("10", "10", "7", strokeBase("1.6")),
        circle("10", "6.8", "0.95", { fill: "currentColor" }),
        path("M10 9.6v4.1", strokeBase("1.7", ROUND)),
    ]),
    reset: icon([
        path("M5.5 7.5A5.5 5.5 0 1 1 5.1 13", strokeBase("1.6", ROUND)),
        path("M5 4.2v3.6h3.6", strokeBase("1.6", ROUND_JOIN)),
    ]),
};

function createSvgNode(tagName, attributes) {
    const node = document.createElementNS(SVG_NS, tagName);
    Object.entries(attributes || {}).forEach(([name, value]) => {
        node.setAttribute(name, value);
    });
    return node;
}

export function createPlayerIcon(iconName) {
    const definition = PLAYER_ICON_DEFINITIONS[iconName];
    if (!definition) {
        return document.createTextNode("");
    }

    const svg = createSvgNode("svg", {
        viewBox: definition.viewBox,
        "aria-hidden": "true",
        focusable: "false",
    });

    definition.children.forEach((child) => {
        svg.appendChild(createSvgNode(child.tagName, child.attributes));
    });

    return svg;
}
