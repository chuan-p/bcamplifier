import { isWebExtensionHost } from "./host-bridge.js";

export const KOFI_SUPPORT_URL = "https://ko-fi.com/chuan_p";

export function resolveReviewLink() {
    if (isWebExtensionHost()) {
        const ua =
            typeof navigator !== "undefined" && navigator.userAgent
                ? navigator.userAgent
                : "";
        if (/firefox/i.test(ua)) {
            return {
                label: "Enjoying Bandcamplifier?",
                meta: "Leave a review on Firefox Add-ons",
                href: "https://addons.mozilla.org/en-US/firefox/addon/bandcamplifier/reviews/",
            };
        }
        return {
            label: "Enjoying Bandcamplifier?",
            meta: "Leave a review on Chrome Web Store",
            href: "https://chromewebstore.google.com/detail/bandcamplifer/ohkoanfoenpenbeehajomlmjnekphbaa/reviews",
        };
    }

    return {
        label: "Enjoying Bandcamplifier?",
        meta: "Leave a review on Greasy Fork",
        href: "https://greasyfork.org/en/scripts/573187-bandcamplifier/feedback",
    };
}
