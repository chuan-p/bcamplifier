import { getReleaseData } from "../../data/release-data.js";
import {
    canUseExternalHostMethod,
    getExternalHostApi,
    isMissingCustomDomainHostPermissionError,
} from "../../utils/host-bridge.js";
import { setCardController } from "../../utils/page.js";
import { cleanText } from "../../utils/text-format.js";
import { normalizeReleaseItemType, normalizeReleaseUrl } from "../../utils/url.js";
import { playSharedTrack } from "../player/player.js";

export const CHECKOUT_AUTO_EXPAND_COUNT = 3;
export const CHECKOUT_INITIAL_VISIBLE_TRACKS = 8;

const DRAWER_CLASS = "bcampx-checkout-drawer";
const DRAWER_ALL_TRACKS_CLASS = "bcampx-checkout-drawer--all-tracks";
const TRACK_LIST_CLASS = "bcampx-checkout-tracks";
const TRACK_ITEM_CLASS = "bcampx-checkout-track-item";
const TRACK_ITEM_EXTRA_CLASS = "bcampx-checkout-track-item--extra";
const TRACK_BTN_CLASS = "bcampx-checkout-track-btn";
const SHOW_TRACKLIST_CLASS = "bcampx-checkout-show-tracklist";
const EXPAND_TRACKS_CLASS = "bcampx-checkout-expand-tracks";
const PERMISSION_BTN_CLASS = "bcampx-checkout-permission-btn";
const RELEASE_URL_ATTR = "data-bcampx-release-url";
const SALE_ITEM_ID_ATTR = "data-bcampx-sale-item-id";

export async function fetchCheckoutCartMetadata({
    fetchImpl = window.fetch.bind(window),
    clientId = "",
} = {}) {
    const params = new URLSearchParams();
    params.set("req", "del");
    params.set("id", "0");
    params.set("sync_num", "0");
    params.set("req_id", String(Math.random()));
    if (clientId) {
        params.set("client_id", String(clientId));
    }

    const response = await fetchImpl("/cart/cb", {
        method: "POST",
        credentials: "same-origin",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
        },
        body: params.toString(),
    });

    if (!response || !response.ok) {
        return { itemsBySaleId: new Map(), syncNum: 0 };
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch (_error) {
        return { itemsBySaleId: new Map(), syncNum: 0 };
    }

    const cartData = payload && payload.cart_data;
    const items = Array.isArray(cartData && cartData.items)
        ? cartData.items
        : [];
    const itemsBySaleId = new Map();

    for (const item of items) {
        const saleId = Number(item && item.id);
        if (!Number.isFinite(saleId) || saleId <= 0) {
            continue;
        }
        const releaseUrl = normalizeReleaseUrl(item.url || "");
        itemsBySaleId.set(saleId, {
            saleItemId: saleId,
            releaseUrl,
            itemType: normalizeReleaseItemType(item.item_type, releaseUrl),
            itemId: Number(item.item_id) || 0,
            bandId: Number(item.band_id) || 0,
        });
    }

    const syncNum = Number(cartData && cartData.sync_num) || 0;
    return { itemsBySaleId, syncNum };
}

export function isCheckoutTracklistElement(node) {
    if (!node || node.nodeType !== 1) {
        return false;
    }

    if (node.classList && node.classList.contains(DRAWER_CLASS)) {
        return true;
    }

    return Boolean(
        typeof node.closest === "function" && node.closest(`.${DRAWER_CLASS}`),
    );
}

export function createCheckoutTracklistController({
    checkoutRoot,
    orderedItems = [],
    doc = document,
    fetchImpl = window.fetch.bind(window),
    clientId = "",
    getReleaseDataImpl = getReleaseData,
    playTrackImpl = playSharedTrack,
    canRequestHostPermission = () =>
        canUseExternalHostMethod("requestHostPermission"),
    requestHostPermissionImpl = (url) => {
        const host = getExternalHostApi();
        return host && typeof host.requestHostPermission === "function"
            ? host.requestHostPermission(url)
            : Promise.reject(new Error("Host permission API unavailable."));
    },
    autoExpandCount = CHECKOUT_AUTO_EXPAND_COUNT,
    initialVisibleTracks = CHECKOUT_INITIAL_VISIBLE_TRACKS,
} = {}) {
    if (!checkoutRoot || !Array.isArray(orderedItems) || !orderedItems.length) {
        return null;
    }

    const entriesBySaleId = new Map();
    const panelsBySaleId = new Map();
    let destroyed = false;
    let latestSyncNum = 0;

    function getOrderedEntries() {
        const entries = [];
        for (const item of orderedItems) {
            const saleId = Number(item && item.sale_item_id);
            const entry = entriesBySaleId.get(saleId);
            if (entry) {
                entries.push(entry);
            }
        }
        return entries;
    }

    function findPanelDrawer(panel) {
        return (
            Array.from((panel && panel.children) || []).find(
                (child) =>
                    child &&
                    child.classList &&
                    child.classList.contains(DRAWER_CLASS),
            ) || null
        );
    }

    function renderEntry(entry) {
        const panel = panelsBySaleId.get(entry.saleItemId);
        if (!panel || !doc.contains(panel)) {
            return;
        }

        if (entry.releaseUrl) {
            panel.setAttribute(RELEASE_URL_ATTR, entry.releaseUrl);
        }
        if (entry.data) {
            setCardController(panel, {
                card: panel,
                releaseUrl: entry.releaseUrl,
                data: entry.data,
            });
        }

        renderDrawer(panel, entry);
    }

    function renderDrawer(panel, entry) {
        let drawer = findPanelDrawer(panel);
        const tracks =
            entry.status === "ready" &&
            entry.data &&
            Array.isArray(entry.data.tracks)
                ? entry.data.tracks
                : [];
        const hasTracks = tracks.length > 0;
        const needsAction = entry.status === "permission";

        if (!hasTracks && !needsAction) {
            if (drawer) {
                drawer.remove();
            }
            return;
        }

        if (!drawer) {
            drawer = doc.createElement("div");
            drawer.className = DRAWER_CLASS;
            drawer.setAttribute(SALE_ITEM_ID_ATTR, String(entry.saleItemId));
            panel.appendChild(drawer);
        }

        if (needsAction) {
            drawer.textContent = "";
            drawer.removeAttribute("data-bcampx-drawer-mode");
            drawer.removeAttribute("data-bcampx-track-count");
            const btn = doc.createElement("button");
            btn.type = "button";
            btn.className = PERMISSION_BTN_CLASS;
            btn.setAttribute(SALE_ITEM_ID_ATTR, String(entry.saleItemId));
            btn.disabled = Boolean(entry.requestingPermission);
            btn.textContent = entry.requestingPermission
                ? "Requesting domain access\u2026"
                : "Allow domain for tracklist";
            drawer.appendChild(btn);
            return;
        }

        if (!entry.expanded) {
            drawer.classList.remove(DRAWER_ALL_TRACKS_CLASS);
            drawer.removeAttribute("data-bcampx-track-count");
            const expectedLabel =
                tracks.length === 1
                    ? "Show 1 track"
                    : `Show ${tracks.length} tracks`;
            const existingShowBtn = drawer.querySelector(
                `button.${SHOW_TRACKLIST_CLASS}`,
            );
            if (
                drawer.getAttribute("data-bcampx-drawer-mode") === "collapsed" &&
                existingShowBtn
            ) {
                existingShowBtn.textContent = expectedLabel;
                return;
            }

            drawer.textContent = "";
            drawer.setAttribute("data-bcampx-drawer-mode", "collapsed");
            const showBtn = doc.createElement("button");
            showBtn.type = "button";
            showBtn.className = SHOW_TRACKLIST_CLASS;
            showBtn.setAttribute(SALE_ITEM_ID_ATTR, String(entry.saleItemId));
            showBtn.setAttribute("aria-expanded", "false");
            showBtn.textContent = expectedLabel;
            drawer.appendChild(showBtn);
            return;
        }

        drawer.classList.toggle(
            DRAWER_ALL_TRACKS_CLASS,
            Boolean(entry.showAllTracks),
        );

        const expectedCount = String(tracks.length);
        const alreadyBuilt =
            drawer.getAttribute("data-bcampx-drawer-mode") === "expanded" &&
            drawer.getAttribute("data-bcampx-track-count") === expectedCount &&
            Boolean(drawer.querySelector(`ol.${TRACK_LIST_CLASS}`));

        if (!alreadyBuilt) {
            drawer.textContent = "";
            drawer.setAttribute("data-bcampx-drawer-mode", "expanded");
            drawer.setAttribute("data-bcampx-track-count", expectedCount);

            const list = doc.createElement("ol");
            list.className = TRACK_LIST_CLASS;

            tracks.forEach((track, index) => {
                const li = doc.createElement("li");
                li.className = TRACK_ITEM_CLASS;
                if (index >= initialVisibleTracks) {
                    li.classList.add(TRACK_ITEM_EXTRA_CLASS);
                }

                const num = doc.createElement("span");
                num.className = "bcampx-checkout-track-num";
                num.textContent = `${index + 1}.`;

                const btn = doc.createElement("button");
                btn.type = "button";
                btn.className = `bcampx__track-link ${TRACK_BTN_CLASS}`;
                btn.setAttribute(SALE_ITEM_ID_ATTR, String(entry.saleItemId));
                btn.setAttribute("data-bcampx-track-index", String(index));
                btn.dataset.trackId = track.trackId || "";
                btn.dataset.streamUrl = track.streamUrl || "";
                btn.disabled = !track.streamUrl;
                btn.textContent = track.title;

                const duration = doc.createElement("span");
                duration.className = "bcampx-checkout-track-duration";
                duration.textContent = track.duration || "";

                li.append(num, btn, duration);
                list.appendChild(li);
            });

            drawer.appendChild(list);

            if (tracks.length > initialVisibleTracks) {
                const expandBtn = doc.createElement("button");
                expandBtn.type = "button";
                expandBtn.className = EXPAND_TRACKS_CLASS;
                expandBtn.setAttribute(SALE_ITEM_ID_ATTR, String(entry.saleItemId));
                drawer.appendChild(expandBtn);
            }
        }

        const expandBtn = drawer.querySelector(`button.${EXPAND_TRACKS_CLASS}`);
        if (expandBtn) {
            expandBtn.textContent = entry.showAllTracks
                ? "Show less"
                : `Expand all (${tracks.length} tracks)`;
            expandBtn.setAttribute(
                "aria-expanded",
                entry.showAllTracks ? "true" : "false",
            );
        }
    }

    async function loadEntryReleaseData(entry) {
        if (destroyed || !entry.releaseUrl) {
            return;
        }

        entry.status = "loading";

        try {
            const result = await getReleaseDataImpl({
                releaseUrl: entry.releaseUrl,
                itemId: entry.itemId,
                itemType: entry.itemType,
                allowCachedTrackSnapshot: true,
            });
            if (destroyed) {
                return;
            }

            const data = result && result.data;
            const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
            if (!tracks.length) {
                entry.data = data || null;
                entry.status = "empty";
                entry.expanded = false;
            } else {
                entry.data = data;
                entry.status = "ready";
                if (!entry.userToggled && entry.index < autoExpandCount) {
                    entry.expanded = true;
                }
            }

            renderEntry(entry);

            if (
                result &&
                result.refreshPromise &&
                typeof result.refreshPromise.then === "function"
            ) {
                void result.refreshPromise
                    .then((refreshed) => {
                        if (destroyed) {
                            return;
                        }
                        const refreshedData = refreshed && refreshed.data;
                        const refreshedTracks =
                            refreshedData && Array.isArray(refreshedData.tracks)
                                ? refreshedData.tracks
                                : [];
                        if (!refreshedTracks.length) {
                            return;
                        }
                        entry.data = refreshedData;
                        entry.status = "ready";
                        if (!entry.userToggled && entry.index < autoExpandCount) {
                            entry.expanded = true;
                        }
                        const panel = panelsBySaleId.get(entry.saleItemId);
                        const existingDrawer = findPanelDrawer(panel);
                        if (existingDrawer) {
                            existingDrawer.removeAttribute("data-bcampx-track-count");
                        }
                        renderEntry(entry);
                    })
                    .catch(() => {});
            }
        } catch (error) {
            if (destroyed) {
                return;
            }

            if (
                isMissingCustomDomainHostPermissionError(error) &&
                canRequestHostPermission()
            ) {
                entry.status = "permission";
            } else {
                entry.status = "error";
            }
            entry.error = error;
            renderEntry(entry);
        }
    }

    async function handlePermissionClick(entry) {
        if (!entry || entry.requestingPermission || !entry.releaseUrl) {
            return;
        }

        entry.requestingPermission = true;
        renderEntry(entry);

        try {
            const response = await requestHostPermissionImpl(entry.releaseUrl);
            entry.requestingPermission = false;
            if (response && response.granted) {
                await loadEntryReleaseData(entry);
                return;
            }
            renderEntry(entry);
        } catch (_error) {
            entry.requestingPermission = false;
            renderEntry(entry);
        }
    }

    const handleClick = (event) => {
        const target = event && event.target;
        if (!target || typeof target.closest !== "function") {
            return;
        }

        const showBtn = target.closest(`button.${SHOW_TRACKLIST_CLASS}`);
        if (showBtn && checkoutRoot.contains(showBtn)) {
            event.preventDefault();
            event.stopPropagation();
            const saleId = Number(showBtn.getAttribute(SALE_ITEM_ID_ATTR));
            const entry = entriesBySaleId.get(saleId);
            if (!entry || entry.status !== "ready") {
                return;
            }
            entry.expanded = true;
            entry.userToggled = true;
            renderEntry(entry);
            return;
        }

        const expandTracksBtn = target.closest(`button.${EXPAND_TRACKS_CLASS}`);
        if (expandTracksBtn && checkoutRoot.contains(expandTracksBtn)) {
            event.preventDefault();
            event.stopPropagation();
            const saleId = Number(expandTracksBtn.getAttribute(SALE_ITEM_ID_ATTR));
            const entry = entriesBySaleId.get(saleId);
            if (!entry || entry.status !== "ready") {
                return;
            }
            entry.showAllTracks = !entry.showAllTracks;
            renderEntry(entry);
            return;
        }

        const permBtn = target.closest(`button.${PERMISSION_BTN_CLASS}`);
        if (permBtn && checkoutRoot.contains(permBtn)) {
            event.preventDefault();
            event.stopPropagation();
            const saleId = Number(permBtn.getAttribute(SALE_ITEM_ID_ATTR));
            const entry = entriesBySaleId.get(saleId);
            if (entry) {
                void handlePermissionClick(entry);
            }
            return;
        }

        const trackBtn = target.closest(`button.${TRACK_BTN_CLASS}`);
        if (trackBtn && checkoutRoot.contains(trackBtn)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.detail > 0 && typeof trackBtn.blur === "function") {
                trackBtn.blur();
            }
            const saleId = Number(trackBtn.getAttribute(SALE_ITEM_ID_ATTR));
            const trackIndex = Number(
                trackBtn.getAttribute("data-bcampx-track-index"),
            );
            const entry = entriesBySaleId.get(saleId);
            const track =
                entry &&
                entry.data &&
                Array.isArray(entry.data.tracks) &&
                entry.data.tracks[trackIndex];
            if (!track || !track.streamUrl) {
                return;
            }
            playTrackImpl(trackBtn, track, entry.data, entry.releaseUrl);
        }
    };

    checkoutRoot.addEventListener("click", handleClick);

    const readyPromise = fetchCheckoutCartMetadata({ fetchImpl, clientId })
        .then(({ itemsBySaleId, syncNum }) => {
            if (Number.isFinite(syncNum) && syncNum > 0) {
                latestSyncNum = syncNum;
            }
            if (destroyed || !itemsBySaleId.size) {
                return;
            }

            orderedItems.forEach((item, index) => {
                const saleItemId = Number(item && item.sale_item_id);
                if (!Number.isFinite(saleItemId) || saleItemId <= 0) {
                    return;
                }
                const meta = itemsBySaleId.get(saleItemId);
                if (!meta || !meta.releaseUrl) {
                    return;
                }
                const entry = {
                    saleItemId,
                    index,
                    releaseUrl: meta.releaseUrl,
                    itemType: meta.itemType,
                    itemId: meta.itemId,
                    title: cleanText(item.item_title || ""),
                    status: "loading",
                    data: null,
                    error: null,
                    expanded: false,
                    userToggled: false,
                    showAllTracks: false,
                    requestingPermission: false,
                };
                entriesBySaleId.set(saleItemId, entry);
            });

            return Promise.all(
                getOrderedEntries().map((entry) => loadEntryReleaseData(entry)),
            );
        })
        .catch(() => {});

    return {
        readyPromise,
        getSyncNum() {
            return latestSyncNum;
        },
        syncPanels(pairs) {
            panelsBySaleId.clear();
            for (const { panel, item } of pairs || []) {
                const saleId = Number(item && item.sale_item_id);
                if (Number.isFinite(saleId) && saleId > 0 && panel) {
                    panelsBySaleId.set(saleId, panel);
                }
            }
            for (const entry of getOrderedEntries()) {
                renderEntry(entry);
            }
        },
        destroy() {
            destroyed = true;
            checkoutRoot.removeEventListener("click", handleClick);
        },
    };
}
