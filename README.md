# Slop Jakarta

A 3D exploration of central Jakarta built from OpenStreetMap geography and building footprints. The current map window covers the area around Monas and Bundaran HI. The scene includes thousands of mapped buildings, actual street lines, parks, tree points, and simple landmark models.

## Run locally

Serve this directory over HTTP (for example, with `python -m http.server 8000`) and open `http://localhost:8000`. The browser needs WebGPU and internet access for the pinned Three.js modules and fonts.

Drag to orbit, scroll to zoom, and use the place buttons to jump to Monas or Bundaran HI.

## Refresh the Jakarta data

The source data uses a small Jakarta bounding box so the scene remains quick to load. Regenerate its geographic data and building assets with:

```sh
python tools/build-jakarta-data.py --json-out /tmp/jakarta-osm.json
node tools/build-osm.mjs --bbox -6.21,106.82,-6.19,106.84 --origin -6.20,106.83 --bearing 0 --default-year 1990 --input /tmp/jakarta-osm.json --out-dir js
```

`build-jakarta-data.py` can also accept a previously downloaded OSM API XML file with `--xml-in`. To cover a different area, update the bounding box and origin in that command, `js/jakarta.js`, and this README.

## Credits and license

Project code is available under the [MIT License](LICENSE). Geographic data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). Three.js and other third-party dependencies retain their respective licenses.
