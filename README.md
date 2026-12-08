# Slop Jakarta

Jakarta city data in the original Slop New York game: the original WebGPU renderer, TSL facade and street materials, lighting, vehicle models, cameras, controls, HUD, and map layout are retained. The playable area follows Jakarta's central corridor from Kota Tua through Monas, Menteng, and Sudirman–Thamrin to GBK and Blok M, with surrounding streets, buildings, parks, and trees sourced from OpenStreetMap.

## Play

[Play Slop Jakarta](https://jakarta.brianrianrehan.com/)

## Run locally

Run `node tools/serve.mjs` and open `http://localhost:8000`. The browser needs WebGPU and internet access for the pinned Three.js modules and fonts.

Choose a mode with the original buttons or keys `1`–`4`. Use `WASD` to move and steer; the helicopter also uses `E`/`Q` to climb and descend. Drag to orbit the chase camera, scroll to zoom, and use the original map and camera controls to explore Jakarta.

## Refresh the Jakarta data

The checked-in data covers the Jakarta play area. To fetch the same OSM bounds again and rebuild the binary building/tree assets:

```sh
python tools/build-jakarta-data.py --bbox=-6.25,106.78,-6.12,106.87 --origin=-6.20,106.825 --json-out=.jakarta-osm.json
node tools/build-osm.mjs --bbox=-6.25,106.78,-6.12,106.87 --origin=-6.20,106.825 --bearing=0 --default-year=1990 --input=.jakarta-osm.json --out-dir=js
```

The fetcher queries the Overpass Asia endpoint in smaller geographic tiles, then merges repeated features by their OSM IDs. It can also read a saved OSM API XML extract through `--xml-in`.

## Credits and license

Project code is available under the [MIT License](LICENSE). Geographic data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). Three.js and other third-party dependencies retain their respective licenses.
