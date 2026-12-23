/**
 * Tells CesiumJS where its static files (Workers, Assets, ThirdParty, Widgets)
 * are served from. scripts/copy-cesium.mjs puts them in public/cesium, which
 * ends up next to index.html.
 *
 * This module MUST be the first import of src/main.ts, so that the global is
 * set before any Cesium module runs. The URL is derived from the page URL, so
 * the app works from any base path and from the Android asset origin.
 */
window.CESIUM_BASE_URL = new URL('cesium/', document.baseURI).href;

export {};
