# Slop Jakarta

Explore central Jakarta in a browser: walk around, drive, cycle, or fly over the city. This remix keeps the original Slop New York game engine and adapts its streets, buildings, landmarks, traffic, and interface for Jakarta.

## Play

[Play Slop Jakarta](https://jakarta.brianrianrehan.com/)

## Run locally

Run `node tools/serve.mjs`, then open [http://localhost:8000](http://localhost:8000). The browser needs WebGPU and internet access for the pinned Three.js modules and fonts.

Choose a mode with the on-screen buttons or keys `1`–`4`. Use `WASD` to move and steer. In the helicopter, use `E` and `Q` to climb and descend. Drag to orbit the chase camera, scroll to zoom, and use the map and camera controls to explore.

## Jakarta map

The playable area follows the central corridor from Kota Tua through Monas, Menteng, and Sudirman–Thamrin to GBK and Blok M. Streets, elevated roads, building footprints, parks, and trees use OpenStreetMap data. Named landmarks and the game’s detailed facade materials are rendered in the original Slop style.

Road data with bridge and layer tags can be refreshed with `node tools/build-jakarta-roads.mjs`.

## Contributors

- [brianrianrehan](https://github.com/brianrianrehan)
- OpenAI Codex (AI coding assistant)

## Credits and license

Project code is available under the [MIT License](LICENSE). Geographic data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). Three.js and other third-party dependencies retain their respective licenses.
