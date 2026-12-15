<div align="center">
  <img src="assets/icons/icon-1024.png" alt="Bandcamplifier icon" width="180" height="180" />
  <h1 align="center">Bandcamplifier</h1>
  <p>
    <a href="https://chromewebstore.google.com/detail/bandcamplifer/ohkoanfoenpenbeehajomlmjnekphbaa">Chrome Web Store</a>
    ·
    <a href="https://addons.mozilla.org/en-US/firefox/addon/bandcamplifier/">Firefox Add-ons</a>
    ·
    <a href="https://greasyfork.org/en/scripts/573187-bandcamplifier">Greasy Fork</a>
  </p>
</div>

Bandcamplifier is an open source userscript and browser extension that improves the Bandcamp feed with release metadata, track playback, wishlist actions, and purchase shortcuts. Made by [chuan](https://www.instagram.com/chuan_p/) with heavy use of Codex.

![Bandcamplifier storefront screenshot](assets/store/store-screenshot-real-02.png)

## Highlights

- Enriches feed cards with release metadata loaded from linked album or track pages
- Turns artist and label `/music` pages into an enhanced release feed
- Replaces the `supported by` column with a readable inline tracklist on compatible cards
- Lets you play tracks from the feed and keeps a persistent bottom player in sync (with selectable appearance, saved volume, customizable keyboard shortcuts, and Media Session controls)
- Adds per-track `wish` actions in the inline tracklist
- Opens Bandcamp's native buy dialog from the feed without automating the final purchase step
- Adds checkout tracklist previews and single-item removal on Bandcamp checkout pages
- Merges adjacent duplicate `bought a track` cards for the same fan and release
- Extends your own collection and wishlist search to release tags, so searching `techno` finds records that only carry that tag (opt-in: enable "Tag search" in the player settings; it is off by default and builds the index in the background)
- Coexists with [Batchcamp](https://github.com/hyphmongo/batchcamp): its bulk-download controls are scoped to the grid view, so they never act on a grid nobody can see (see [Batchcamp coexistence](#batchcamp-coexistence))

## Batchcamp coexistence

Batchcamp injects a download checkbox into every item of Bandcamp's own collection grid, plus floating Select All / Download controls. The enhanced feed replaces that grid and moves it offscreen (with pointer events disabled), so those checkboxes are unreachable from the list view.

The whole fix is one scoped CSS rule: while the enhanced feed is showing, Batchcamp's floating controls are hidden.

```css
.bcampx-label-feed-page--enhanced #select-all,
.bcampx-label-feed-page--enhanced .bc-select-all-wrapper,
.bcampx-label-feed-page--enhanced .bc-download-wrapper,
.bcampx-label-feed-page--enhanced .bc-dropdown {
  display: none !important;
}
```

Showing Bandcamp's grid removes that class and Batchcamp is fully usable again, with whatever it had selected still selected. Its DOM, its store and its selection state are never touched, nothing is detected or polled, and the rule simply matches nothing when Batchcamp is not installed.

The trade-off is explicit: Batchcamp's bulk download lives in the grid view. Switch to the grid (top-right toggle) when you want it; while you are browsing the feed it stays out of the way.

## Project Layout

- [`src/userscript.meta.js`](./src/userscript.meta.js): userscript metadata block and the single source of truth for the version
- [`src/index.js`](./src/index.js): userscript entry point
- [`src/state.js`](./src/state.js): shared configuration, constants, and runtime state
- [`src/bcamplifier.core.js`](./src/bcamplifier.core.js): bootstrap, page/card detection, settings, observers, and auto-fetch scheduling
- [`src/features/feed/`](./src/features/feed): feed card DOM helpers, adjacent track-purchase merging, card rendering, and artist/label/collection feeds
- [`src/features/player/`](./src/features/player): shared audio, playback routing, player shell, viewport follow, shortcuts, settings, and wishlist sync
- [`src/features/release/`](./src/features/release): release page buy autofill, shortcuts, collection search handoff, unavailable-link guards, and per-track wishlist/buy helpers
- [`src/features/checkout/`](./src/features/checkout): single-item cart removal and checkout tracklist preview
- [`src/data/`](./src/data): release page parser, release transport/cache, fan collection data, and local tag index
- [`src/styles/`](./src/styles): CSS bundled into the generated userscript
- [`src/ui/`](./src/ui): UI modules bundled into the generated userscript
- [`src/utils/`](./src/utils): shared async, DOM, page detection, hook registries, storage, text-formatting, and host-error modules
- [`bcamplifier.user.js`](./bcamplifier.user.js): generated release userscript
- [`bcamplifier.dev.user.js`](./bcamplifier.dev.user.js): local Tampermonkey dev loader
- [`extension/`](./extension): Chrome/Firefox manifests, extension adapters (`extension.shared.js`, `extension.content.js`, `extension.background.js`, `extension.host-permission.*`), and generated `extension.host-errors.js`
- [`tests/unit/`](./tests/unit): Node unit tests
- [`scripts/`](./scripts): build, architecture, version, and smoke verification helpers

## Installation

### Userscript

Bandcamplifier ships as a Tampermonkey userscript through the public Bandcamplifier release you distribute. For local testing or self-hosting, build the repository release file [`bcamplifier.user.js`](./bcamplifier.user.js) from the split source files in [`src/`](./src).

The release userscript:

- keeps the full `@match` scope required by feed, album, and track helper flows
- no longer points to local `127.0.0.1` update metadata
- preserves Bandcamp-native `buy` support

Why the broad `@match` is still needed:

- the feed UI runs on `bandcamp.com`
- release pages run on `*.bandcamp.com`
- wishlist and buy helpers need to execute in the real Bandcamp release-page context

### Browser Extension

Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/bandcamplifer/ohkoanfoenpenbeehajomlmjnekphbaa) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/bandcamplifier/), or download a packaged build from [GitHub Releases](https://github.com/chuan-p/bcamplifier/releases).

To build the browser-specific packages from source:

```sh
./scripts/build-extension.sh
```

This produces:

- `dist/bcamplifier-chrome.zip`
- `dist/bcamplifier-firefox.xpi`

Load locally:

- Chrome: open `chrome://extensions`, enable Developer mode, click `Load unpacked`, then select `dist/chrome-unpacked`
- Firefox: open `about:debugging#/runtime/this-firefox`, click `Load Temporary Add-on`, then select `dist/firefox/manifest.json` (generated by the build step above)

## Permissions And Behavior

The userscript uses:

- `GM_xmlhttpRequest`
- `GM_getValue`
- `GM_setValue`

It can:

- fetch Bandcamp release HTML to parse metadata
- fetch Bandcamp's collection/item and compact release JSON APIs to index release tags for search
- cache parsed release data and the tag index locally
- create hidden helper iframes for some authenticated per-track actions
- open a Bandcamp tab for `buy` and trigger Bandcamp's native purchase dialog there

It can affect Bandcamp account state only when the user explicitly clicks a control such as:

- per-track `wish`
- the bottom-player wishlist button

It does not auto-buy anything. The `buy` shortcut opens Bandcamp's own UI and leaves final confirmation to the user.

## Local Development

Use the dev loader during active work:

- [`bcamplifier.dev.user.js`](./bcamplifier.dev.user.js)

Build the single-file userscript after editing files in [`src/`](./src):

```sh
npm install
node scripts/build-userscript.mjs
```

The build uses [esbuild](https://esbuild.github.io/) to bundle and minify the ES modules in [`src/`](./src) into the released userscript.

Start a local server from the repository root:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Then install the dev loader in Tampermonkey. It uses `@require` to pull the local working copy.

The dev loader:

- keeps its own local `@updateURL` and `@downloadURL`
- points `@require` at `http://127.0.0.1:8000/bcamplifier.user.js`
- matches the same Bandcamp page scope as the release script so helper flows still work during development

Recommended workflow:

1. Edit the split source files in [`src/`](./src).
2. Use `bcamplifier.dev.user.js` while iterating locally.
3. Rebuild `bcamplifier.user.js` before testing or packaging.
4. Bump `@version` in [`src/userscript.meta.js`](./src/userscript.meta.js) when you want Tampermonkey to detect a fresh release build.

## Validation

Run the core checks from the repository root:

```sh
npm run check
git diff --exit-code -- bcamplifier.user.js extension/extension.host-errors.js
npm run test:fixtures
npm run build:extension
./scripts/smoke-test-extension.sh
./scripts/smoke-test-firefox.sh
```

The verification helpers are:

- `npm run check`: runs `npm run build`, version consistency, unused symbol check, architecture/layer check, extension scope check, and all unit tests
- `npm test` (`tests/unit/test-*.mjs`): runs all unit tests (async primitives, date/text formatting, release parser, checkout helpers, tag-index persistence, host errors, and extension host/permission bridges)
- [`scripts/run-fixture-tests.mjs`](./scripts/run-fixture-tests.mjs): unified headless Chrome fixture test runner covering feed, artist/label `/music`, grid-to-list switching, buy-link titles, description URL wrapping, helper auth, fan profiles/collection/wishlist/tag search, own-collection purchase preservation, Batchcamp coexistence, init failure isolation, and playback intent
- [`scripts/check-extension-scope.sh`](./scripts/check-extension-scope.sh): locks extension scope to the intended Bandcamp URLs
- [`scripts/smoke-test-extension.sh`](./scripts/smoke-test-extension.sh): checks that the Chrome build loads without manifest-level errors
- [`scripts/smoke-test-firefox.sh`](./scripts/smoke-test-firefox.sh): installs the Firefox package temporarily and verifies the shared core against a local HTTPS fixture
- [`scripts/smoke-test-userscript.sh`](./scripts/smoke-test-userscript.sh): boots the built userscript against a local HTTPS fixture through Playwright

## Configuration

Edit the `CONFIG` object in [`src/state.js`](./src/state.js) to tune behavior:

- `autoFetchOnVisible`
- `expandAfterAutoFetch`
- `cacheTtlMs`
- `trackCacheTtlMs`
- `maxReleaseCacheEntries`
- `maxTracks`
- `maxDescriptionLength`
- `autoExpandTracks`
- `enableTrackRowActions`
- `showCollectionCounts`
- `maxSupporterExactCount`
- `maxSupporterRefreshPages`

## Status And Tradeoffs

- The project relies on Bandcamp's current DOM and helper flows.
- `buy` support depends on Bandcamp keeping a native track-page purchase dialog in roughly the same shape.
- Some helper features require the broader `@match` scope and will not work if the script is limited to feed URLs only.
- Full logged-in Bandcamp interaction still needs manual browser verification before each release.

## Contributing

Contributions are welcome. Start with [`CONTRIBUTING.md`](./CONTRIBUTING.md) for development and pull request guidance.

## License

MIT. See [`LICENSE`](./LICENSE).
