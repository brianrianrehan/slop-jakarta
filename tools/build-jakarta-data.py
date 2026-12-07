#!/usr/bin/env python3
"""Fetch and prepare the Jakarta OSM extract used by this remix.

The standard OSM map endpoint returns XML. This small standard-library-only
bridge turns its building and tree features into the format consumed by
build-osm.mjs, and writes roads and parks as compact JavaScript data.
"""
import argparse
import json
import urllib.request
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
    args = p.parse_args()
    south, west, north, east = map(float, args.bbox.split(','))
    origin_lat, origin_lon = map(float, args.origin.split(','))

    if args.xml_in:
        root = ET.parse(args.xml_in).getroot()
    else:
        url = f'https://api.openstreetmap.org/api/0.6/map?bbox={west},{south},{east},{north}'
        req = urllib.request.Request(url, headers={'User-Agent': 'SlopJakarta/1.0 (city simulation remix)'})
        with urllib.request.urlopen(req, timeout=90) as response:
            root = ET.fromstring(response.read())

    nodes = {}
    for node in root.findall('node'):
        nodes[node.attrib['id']] = (float(node.attrib['lon']), float(node.attrib['lat']))

    elements, roads, parks = [], [], []
    road_types = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service'}
    for node in root.findall('node'):
        tags = {t.attrib['k']: t.attrib['v'] for t in node.findall('tag')}
        if tags.get('natural') == 'tree':
            elements.append({'type': 'node', 'id': int(node.attrib['id']), 'lon': float(node.attrib['lon']), 'lat': float(node.attrib['lat']), 'tags': tags})

    for way in root.findall('way'):
        tags = {t.attrib['k']: t.attrib['v'] for t in way.findall('tag')}
        refs = [nd.attrib['ref'] for nd in way.findall('nd')]
        coords = [nodes[r] for r in refs if r in nodes]
        if len(coords) < 2:
            continue
        geometry = [{'lon': lon, 'lat': lat} for lon, lat in coords]
        if 'building' in tags and len(coords) >= 4:
            elements.append({'type': 'way', 'id': int(way.attrib['id']), 'tags': tags, 'geometry': geometry})
        highway = tags.get('highway')
        if highway in road_types:
            roads.append({'name': tags.get('name', ''), 'type': highway, 'points': [world(lon, lat, origin_lat, origin_lon) for lon, lat in coords]})
        if len(coords) >= 4 and (tags.get('leisure') == 'park' or tags.get('landuse') in {'grass', 'recreation_ground'}):
            parks.append({'name': tags.get('name', ''), 'points': [world(lon, lat, origin_lat, origin_lon) for lon, lat in coords]})

    with open(args.json_out, 'w', encoding='utf-8') as f:
        json.dump({'elements': elements}, f, separators=(',', ':'))
    with open(args.geo_out, 'w', encoding='utf-8') as f:
        f.write('// Generated from OpenStreetMap API data; © OpenStreetMap contributors (ODbL).\n')
        f.write(f'// Frame origin: {origin_lat},{origin_lon}; bbox: {args.bbox}.\n')
        f.write('export const ROADS = ' + json.dumps(roads, separators=(',', ':')) + ';\n')
        f.write('export const PARKS = ' + json.dumps(parks, separators=(',', ':')) + ';\n')
    print(f'Prepared {sum(1 for e in elements if e["type"] == "way")} building outlines, {len(roads)} road ways, and {len(parks)} park polygons.')


if __name__ == '__main__':
    main()
