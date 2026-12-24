# Using real maps in Sky Cordon: licensing

Research into published licence terms, done on 22 December 2026. It is not legal advice, and terms should be re-checked before a store release.

## Short answer

Yes, you can use real satellite maps without copyright trouble, provided the game takes its imagery from sources that are published for free reuse and shows their credits. This project is built only on such sources.

What you must not do is copy imagery out of Google Maps, Google Earth, Esri, Bing or similar commercial services. Those can only be used through the provider's own account, key and terms.

## What the game uses

"Read" means the licence text itself was read during this research (from the rights holder's own repository, or a copy of the official document). "Summary" means only search summaries were available.

| Source | Used for | Licence | Commercial use | Evidence |
|---|---|---|---|---|
| NASA Blue Marble | Base globe (bundled), taken as ready-made tiles from the public copy at `s3.amazonaws.com/com.modestmaps.bluemarble` | US government work, generally not subject to copyright in the United States | Yes | Summary |
| ESA WorldCover 2021 Sentinel-2 composites | Detailed 10 m demo areas (bundled) | CC BY 4.0: "provided free of charge, without restriction of use" | Yes, with credit | Read |
| Copernicus Sentinel data (underlies the two rows around this one) | — | EU legal notice: "free, full and open" access, including reproduction, distribution and adaptation | Yes, with credit | Read (copy of the notice) |
| EOX Sentinel-2 cloudless, 2016 layer | Sharp detail everywhere, streamed from `tiles.maps.eox.at` when the phone is online (can be switched off in the menu). The game requests only the 2016 layer; the 2017 layer is also openly licensed but has large blank areas | CC BY 4.0 | Yes, with credit | Read on 23 Dec 2026 in the service's own description: the layer is "released under Creative Commons Attribution 4.0"; the service lists fees as "None" and says "Proper attribution is required for any usage" |
| Tone map `public/basemap/tone.png` | Small map of regional colour averages with which the game corrects the streamed pictures (bundled; made by `tools/basemap/build_tone.py`) | Derived from the EOX 2016 layer (CC BY 4.0) and NASA Blue Marble | Yes, with credit | See the rows of these two sources |
| Mapzen/Tilezen Terrain Tiles | Terrain elevation | Open data from several agencies; attribution required | Yes, with credit | Read |
| Natural Earth | City names for place search | Public domain | Yes | Read |
| CesiumJS | 3D globe engine | Apache 2.0 | Yes | Read |
| Preact and Preact Signals | The game's buttons and menus | MIT | Yes | Licence files in the installed packages |
| Sentinel Hub custom script "Sentinel-2 L2A True Color Optimized" | Colour formula in `tools/theaters/color.py`, used to make the demo pictures; not part of the app | CC BY-SA 4.0 | Yes, with credit; the adapted functions keep the same licence | Read on 23 Dec 2026 |
| Gradle wrapper | Build tool in `android/` (`gradlew`, `gradlew.bat`, `gradle-wrapper.jar`) | Apache 2.0 | Yes | Notices in the files themselves |

Conditions that come with these:

- **NASA** asks for a credit, and its logo and insignia may not be used, nor may the game imply NASA endorses it.
- **EOX layers from 2018 onward are CC BY-NC-SA 4.0 (non-commercial)**. Only the 2016 and 2017 layers are safe for a commercial release.
- **CC BY 4.0** requires the credit, a link to the licence, and a note that the imagery was modified (it is re-coloured and re-tiled here).
- **CesiumJS (Apache 2.0) and Preact (MIT)** require their licence text to go along with every copy handed out. The build copies the licence files of `cesium`, `preact`, `@preact/signals` and `@preact/signals-core` from `node_modules` into `public/licenses/` (`scripts/copy-cesium.mjs`), so they are in `dist/` and in the app. The credits page names CesiumJS and Preact.

## Sources that need your own account

Google Map Tiles (including Photorealistic 3D Tiles), Esri World Imagery, Mapbox, MapTiler and Azure Maps offer sharper imagery, but only under your own account, API key and their terms (attribution, usually no caching or offline use). None is built into the game.

## Do not use

- **Imagery copied or scraped from Google Maps or Google Earth.** Google's terms say you may not "copy the content" unless its permissions page or the law allows it.
- **OpenStreetMap's public tile servers as an app backend.** OSM data is free; its tile servers are not, and the policy forbids bulk downloading.
- **EOX Sentinel-2 cloudless layers from 2018 onward** in anything commercial.

## Credits text for the app

```
Base imagery: NASA Earth Observatory, Blue Marble: Next Generation.
Detailed imagery: © ESA WorldCover project 2021 / Contains modified Copernicus
Sentinel data (2021) processed by ESA WorldCover consortium, CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/); colours and tiling modified.
Streamed imagery: EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH
(Contains modified Copernicus Sentinel data 2016), CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/); colours modified.
Terrain: Mapzen Terrain Tiles. ArcticDEM terrain data DEM(s) were created from
DigitalGlobe, Inc., imagery and funded under National Science Foundation awards
1043681, 1559691, and 1542736; Australia terrain data © Commonwealth of Australia
(Geoscience Australia) 2017; Austria terrain data © offene Daten Österreichs –
Digitales Geländemodell (DGM) Österreich; Canada terrain data contains information
licensed under the Open Government Licence – Canada; Europe terrain data produced
using Copernicus data and information funded by the European Union - EU-DEM layers;
Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration;
Mexico terrain data source: INEGI, Continental relief, 2016; New Zealand terrain
data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New
Zealand Government (All rights reserved); Norway terrain data © Kartverket; United
Kingdom terrain data © Environment Agency copyright and/or database right 2015. All
rights reserved; United States 3DEP (formerly NED) and global GMTED2010 and SRTM
terrain data courtesy of the U.S. Geological Survey.
Place names: Made with Natural Earth.
3D engine: CesiumJS (Apache License 2.0).
Buttons and menus: Preact and Preact Signals (MIT License).
```

## Other things that could cause trouble (not copyright)

| Risk | What the game does |
|---|---|
| Google Play does not allow apps that "capitalize on or are insensitive toward a sensitive event", and lists conflicts among its examples (summary only) | Sides are fictional Blue and Red; no real countries, forces or current conflicts in names, scenarios or store text |
| Real weapon names and maker logos are trademarks | Generic names only. A player can rename any unit on their own device in the unit editor; the game ships no real product names |
| Some countries regulate how borders are drawn on maps | No political borders or country labels are drawn |
| Streaming tiles exposes the player's IP address to the tile host | Declare this in the store's data-safety form if streaming is enabled |

## Not verified

- **NASA's own usage-guideline page.** NASA's sites could not be reached during this research, so this rests on search summaries.
- **Whether EOX's free tile server is meant to carry a published app's traffic.** Its description states no fees and requires credit, but it promises nothing about capacity or availability. That is fine for your own use; before a store release with many players, ask EOX or host the tiles yourself (the licence allows it).
- **The title "Sky Cordon".** No name or trademark check was completed.
- **A second, independent check of these findings.** It has not been done.

## Sources

- ESA WorldCover dataset README: https://github.com/ESA-WorldCover/esa-worldcover-datasets
- AWS open-data registry entry for the WorldCover composites: https://github.com/awslabs/open-data-registry/blob/main/datasets/esa-worldcover-vito-composites.yaml
- Copernicus Sentinel data legal notice: https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice
- EOX Sentinel-2 cloudless: https://s2maps.eu
- Terrain Tiles attribution: https://github.com/tilezen/joerd/blob/master/docs/attribution.md
- Natural Earth terms: https://github.com/nvkelso/natural-earth-vector/blob/master/LICENSE.md
- NASA GIBS data-use guidance: https://github.com/nasa-gibs/gibs-api-docs
- CesiumJS licence: https://github.com/CesiumGS/cesium/blob/main/LICENSE.md
- Google Maps/Earth additional terms: https://www.google.com/help/terms_maps/ and permissions page: https://www.google.com/permissions/geoguidelines/
- OpenStreetMap tile usage policy: https://operations.osmfoundation.org/policies/tiles/
