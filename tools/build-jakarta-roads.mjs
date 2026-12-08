#!/usr/bin/env node
// Refresh only the Jakarta road network, retaining bridge/tunnel/layer tags from OSM.
// Usage: node tools/build-jakarta-roads.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = path.join(root, 'js/jakarta-geodata.js');
const bbox = [-6.25, 106.78, -6.12, 106.87];
const origin = [-6.20, 106.825];
const tileSize = 0.05;
const endpoints = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter'
];
const roadTypes = 'motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service';
const radians = Math.PI / 180;
const a = 6378137, e2 = 6.69437999014e-3, phi = origin[0] * radians;
const kx = radians * (a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2)) * Math.cos(phi);
const ky = radians * (a * (1 - e2) / (1 - e2 * Math.sin(phi) ** 2) ** 1.5);
const world = (lon, lat) => [(lon - origin[1]) * kx, -(lat - origin[0]) * ky];
const isTagged = (value) => value != null && !['no', 'false', '0'].includes(String(value).toLowerCase());

async function queryTile(south, west, north, east) {
  const query = `[out:json][timeout:240];way["highway"~"^(${roadTypes})$"](${south},${west},${north},${east});out body geom;`;
  let lastError;
  for (const endpoint of endpoints) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'SlopJakarta/1.0 (local city remix)' },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(260_000)
        });
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const result = await response.json();
        if (result.remark) throw new Error(result.remark);
        return result.elements || [];
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
      }
    }
  }
  throw lastError || new Error('Overpass request failed');
}

const roads = new Map();
const [south, west, north, east] = bbox;
const rows = Math.ceil((north - south) / tileSize), cols = Math.ceil((east - west) / tileSize);
for (let row = 0; row < rows; row++) {
  for (let col = 0; col < cols; col++) {
    const s = south + row * tileSize, w = west + col * tileSize;
    const n = Math.min(north, s + tileSize), e = Math.min(east, w + tileSize);
    const ways = await queryTile(s, w, n, e);
    for (const way of ways) {
      const tags = way.tags || {}, points = (way.geometry || []).map((p) => world(p.lon, p.lat));
      if (points.length < 2) continue;
      const layerTag = Number.parseInt(tags.layer, 10);
      const layer = Number.isFinite(layerTag) ? layerTag : isTagged(tags.bridge) ? 1 : isTagged(tags.tunnel) ? -1 : 0;
      roads.set(way.id, {
        name: tags.name || '', type: tags.highway, layer,
        bridge: isTagged(tags.bridge), tunnel: isTagged(tags.tunnel), points
      });
    }
    console.log(`[osm] roads tile ${row * cols + col + 1}/${rows * cols}: ${roads.size.toLocaleString()} unique ways`);
    if (row * cols + col + 1 < rows * cols) await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}

const source = fs.readFileSync(output, 'utf8');
const parksMarker = 'export const PARKS = ';
const parksStart = source.indexOf(parksMarker);
if (parksStart < 0) throw new Error(`Could not find PARKS export in ${output}`);
const parks = source.slice(parksStart + parksMarker.length).trim().replace(/;\s*$/, '');
JSON.parse(parks);
const header = `// Generated from OpenStreetMap data; © OpenStreetMap contributors (ODbL).\n// Frame origin: ${origin[0]},${origin[1]}; bbox: ${bbox.join(',')}.\n`;
fs.writeFileSync(output, `${header}export const ROADS = ${JSON.stringify([...roads.values()])};\nexport const PARKS = ${parks};\n`);
console.log(`[osm] wrote ${roads.size.toLocaleString()} Jakarta road ways with bridge, tunnel, and layer tags.`);
