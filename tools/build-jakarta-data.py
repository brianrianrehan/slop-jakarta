#!/usr/bin/env python3
"""Fetch and prepare the Jakarta OSM extract used by this remix.

This standard-library-only bridge queries selected OSM features through the
Overpass API and writes the building/tree input for build-osm.mjs plus compact
road and park JavaScript data.
"""
import argparse
import json
import math
import time
import urllib.parse
import urllib.request
import urllib.error
import xml.etree.ElementTree as ET


def world(lon, lat, origin_lat, origin_lon):
    # Local tangent plane in metres, with true north toward -z.
    import math
    a = 6378137.0
    e2 = 6.69437999014e-3
    phi = math.radians(origin_lat)
    kx = math.pi / 180 * (a / math.sqrt(1 - e2 * math.sin(phi) ** 2)) * math.cos(phi)
    ky = math.pi / 180 * (a * (1 - e2) / (1 - e2 * math.sin(phi) ** 2) ** 1.5)
    return [(lon - origin_lon) * kx, -(lat - origin_lat) * ky]


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--bbox', default='-6.21,106.82,-6.19,106.84', help='south,west,north,east')
    p.add_argument('--origin', default='-6.20,106.83', help='latitude,longitude')
    p.add_argument('--json-out', required=True, help='temporary Overpass-style JSON input for build-osm.mjs')
    p.add_argument('--geo-out', default='js/jakarta-geodata.js')
    p.add_argument('--xml-in', help='reuse an OSM API XML file instead of downloading it')
    p.add_argument('--tile-size', type=float, default=0.05, help='maximum side of each Overpass API tile in degrees')
    args = p.parse_args()
    south, west, north, east = map(float, args.bbox.split(','))
    origin_lat, origin_lon = map(float, args.origin.split(','))

    elements, roads, parks = {}, {}, {}
    road_types = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service'}

    def consume(root):
        nodes = {n.attrib['id']: (float(n.attrib['lon']), float(n.attrib['lat'])) for n in root.findall('node')}
        for node in root.findall('node'):
            tags = {t.attrib['k']: t.attrib['v'] for t in node.findall('tag')}
            if tags.get('natural') == 'tree':
                key = ('node', int(node.attrib['id']))
                elements[key] = {'type': 'node', 'id': key[1], 'lon': float(node.attrib['lon']), 'lat': float(node.attrib['lat']), 'tags': tags}
        for way in root.findall('way'):
            tags = {t.attrib['k']: t.attrib['v'] for t in way.findall('tag')}
            refs = [nd.attrib['ref'] for nd in way.findall('nd')]
            coords = [nodes[r] for r in refs if r in nodes]
            if len(coords) < 2:
                continue
            geometry = [{'lon': lon, 'lat': lat} for lon, lat in coords]
            way_id = int(way.attrib['id'])
            if 'building' in tags and len(coords) >= 4:
                elements[('way', way_id)] = {'type': 'way', 'id': way_id, 'tags': tags, 'geometry': geometry}
            highway = tags.get('highway')
            if highway in road_types:
                roads[way_id] = {'name': tags.get('name', ''), 'type': highway,
                    'layer': int(tags.get('layer', '1' if tags.get('bridge') not in (None, 'no') else '-1' if tags.get('tunnel') not in (None, 'no') else '0')),
                    'bridge': tags.get('bridge', 'no') not in ('no', 'false', '0'),
                    'tunnel': tags.get('tunnel', 'no') not in ('no', 'false', '0'),
                    'points': [world(lon, lat, origin_lat, origin_lon) for lon, lat in coords]}
            if len(coords) >= 4 and (tags.get('leisure') == 'park' or tags.get('landuse') in {'grass', 'recreation_ground'}):
                parks[way_id] = {'name': tags.get('name', ''), 'points': [world(lon, lat, origin_lat, origin_lon) for lon, lat in coords]}

    def consume_overpass(data):
        for element in data.get('elements', []):
            tags = element.get('tags', {})
            kind, element_id = element.get('type'), int(element.get('id', 0))
            if kind == 'node' and tags.get('natural') == 'tree':
                elements[('node', element_id)] = {'type': 'node', 'id': element_id,
                    'lon': element['lon'], 'lat': element['lat'], 'tags': tags}
                continue
            if kind != 'way':
                continue
            coords = element.get('geometry', [])
            if len(coords) < 2:
                continue
            geometry = [{'lon': p['lon'], 'lat': p['lat']} for p in coords]
            if 'building' in tags and len(coords) >= 4:
                elements[('way', element_id)] = {'type': 'way', 'id': element_id, 'tags': tags, 'geometry': geometry}
            highway = tags.get('highway')
            if highway in road_types:
                roads[element_id] = {'name': tags.get('name', ''), 'type': highway,
                    'layer': int(tags.get('layer', '1' if tags.get('bridge') not in (None, 'no') else '-1' if tags.get('tunnel') not in (None, 'no') else '0')),
                    'bridge': tags.get('bridge', 'no') not in ('no', 'false', '0'),
                    'tunnel': tags.get('tunnel', 'no') not in ('no', 'false', '0'),
                    'points': [world(p['lon'], p['lat'], origin_lat, origin_lon) for p in coords]}
            if len(coords) >= 4 and (tags.get('leisure') == 'park' or tags.get('landuse') in {'grass', 'recreation_ground'}):
                parks[element_id] = {'name': tags.get('name', ''),
                    'points': [world(p['lon'], p['lat'], origin_lat, origin_lon) for p in coords]}

    if args.xml_in:
        consume(ET.parse(args.xml_in).getroot())
    else:
        size = max(0.005, args.tile_size)
        cols = math.ceil((east - west) / size)
        rows = math.ceil((north - south) / size)
        pending = [(west + col * size, south + row * size, min(east, west + (col + 1) * size), min(north, south + (row + 1) * size))
                   for row in range(rows) for col in range(cols)]
        tile_index = 0
        while pending:
            w, s, e, n = pending.pop(0)
            box = f'{s},{w},{n},{e}'
            query = (f'[out:json][timeout:240];(way["building"]({box});'
                     f'way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)$"]({box});'
                     f'node["natural"="tree"]({box});way["leisure"="park"]({box});'
                     f'way["landuse"~"^(grass|recreation_ground)$"]({box}););out body geom;')
            url = 'https://ovp.dresel.systems/api-as/interpreter'
            body = urllib.parse.urlencode({'data': query}).encode()
            req = urllib.request.Request(url, data=body, headers={
                'User-Agent': 'SlopJakarta/1.0 (local city remix)',
                'Content-Type': 'application/x-www-form-urlencoded'
            })
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(req, timeout=300) as response:
                        data = json.loads(response.read())
                    break
                except urllib.error.HTTPError as exc:
                    message = exc.read().decode('utf-8', errors='replace')
                    if exc.code in {429, 502, 503, 504} and attempt < 3:
                        time.sleep(8 * (attempt + 1))
                        continue
                    raise RuntimeError(f'Overpass API tile failed ({exc.code}): {message[:240]}') from exc
            if data.get('remark'):
                raise RuntimeError(f'Overpass API rejected a tile: {data["remark"][:240]}')
            consume_overpass(data)
            tile_index += 1
            print(f'Fetched OSM tile {tile_index}; {len(pending)} remaining, {len(elements):,} building/tree records so far.', flush=True)
            if pending:
                time.sleep(2)

    with open(args.json_out, 'w', encoding='utf-8') as f:
        json.dump({'elements': list(elements.values())}, f, separators=(',', ':'))
    with open(args.geo_out, 'w', encoding='utf-8') as f:
        f.write('// Generated from OpenStreetMap data; © OpenStreetMap contributors (ODbL).\n')
        f.write(f'// Frame origin: {origin_lat},{origin_lon}; bbox: {args.bbox}.\n')
        f.write('export const ROADS = ' + json.dumps(list(roads.values()), separators=(',', ':')) + ';\n')
        f.write('export const PARKS = ' + json.dumps(list(parks.values()), separators=(',', ':')) + ';\n')
    print(f'Prepared {sum(1 for e in elements.values() if e["type"] == "way"):,} building outlines, {len(roads):,} road ways, and {len(parks):,} park polygons.')


if __name__ == '__main__':
    main()
