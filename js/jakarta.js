import * as THREE from 'three/webgpu';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { REAL_BUILDINGS } from './building-geodata.js';
import { REAL_TREES } from './tree-geodata.js';
import { ROADS, PARKS } from './jakarta-geodata.js';
import { ThirdPersonControllerManager } from './controllers.js';
import { CameraSystem } from './cameras.js';
import { LightingSystem } from './lighting.js';
import { createBuildingFootprints } from './building-footprints.js';
import { createPreWarBuildingMaterial, createCurtainWallMaterial, createRoadSurfaceMaterial, createParkLawnMaterial } from './tsl-materials.js';
import { createTreeField } from './trees.js';
import { CityAudioSystem } from './audio-system.js';
import { TouchControls } from './touch-controls.js';
import { GamepadControls } from './gamepad-controls.js';
import { PersonCrowd, PersonRig } from './pedestrians.js';
import { BODY_SPECS, buildCarGeometry, buildCarProxyGeometry, buildSteerableWheelGeo, createCarWheelMaterial, createLoftedCarMaterial, carStyleCode, withCarSeed } from './cars.js';

const ORIGIN = { lat: -6.20, lon: 106.825 };
const ROAD_WIDTHS = { motorway: 23, trunk: 19, primary: 16, secondary: 13, tertiary: 10, residential: 7, unclassified: 7, living_street: 5, service: 4 };
const PEDESTRIAN_ROAD_TYPES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service']);
const roadLayer = (road) => Number.isFinite(road.layer) ? road.layer : road.bridge ? 1 : road.tunnel ? -1 : 0;
function roadSurfaceHeight(road, distance) {
  const height = Math.max(0, roadLayer(road)) * 5.5;
  if (!height) return 0;
  const ramp = Math.min(42, road.length * 0.32);
  if (ramp <= 0) return height;
  const blend = Math.max(0, Math.min(1, distance / ramp, (road.length - distance) / ramp));
  return height * blend * blend * (3 - 2 * blend);
}
function createRoadElevationLookup() {
  const cellSize = 96, cells = new Map();
  for (const source of ROADS) {
    if (roadLayer(source) <= 0 || source.points.length < 2) continue;
    const lengths = [0];
    for (let i = 1; i < source.points.length; i++) {
      const a = source.points[i - 1], b = source.points[i];
      lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const road = { ...source, length: lengths.at(-1) };
    const width = ROAD_WIDTHS[source.type] || 7;
    for (let i = 1; i < source.points.length; i++) {
      const a = source.points[i - 1], b = source.points[i];
      const pad = width * 0.5 + 3;
      const segment = { a, b, road, width, from: lengths[i - 1], to: lengths[i] };
      for (let ix = Math.floor((Math.min(a[0], b[0]) - pad) / cellSize); ix <= Math.floor((Math.max(a[0], b[0]) + pad) / cellSize); ix++) {
        for (let iz = Math.floor((Math.min(a[1], b[1]) - pad) / cellSize); iz <= Math.floor((Math.max(a[1], b[1]) + pad) / cellSize); iz++) {
          const key = `${ix},${iz}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(segment);
        }
      }
    }
  }
  return (x, z, mode, heading, previousY) => {
    const ix = Math.floor(x / cellSize), iz = Math.floor(z / cellSize);
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const segment of cells.get(`${ix + dx},${iz + dz}`) || []) {
        const vx = segment.b[0] - segment.a[0], vz = segment.b[1] - segment.a[1];
        const lenSq = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - segment.a[0]) * vx + (z - segment.a[1]) * vz) / lenSq));
        const px = segment.a[0] + vx * t, pz = segment.a[1] + vz * t;
        const distanceSq = (x - px) ** 2 + (z - pz) ** 2;
        const margin = segment.width * 0.5 + (mode === 'person' ? 2.8 : 1.25);
        if (distanceSq > margin * margin) continue;
        const yaw = Math.atan2(vx, vz);
        let headingPenalty = 0;
        if (Number.isFinite(heading)) {
          const delta = Math.abs(Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw)));
          const aligned = Math.min(delta, Math.PI - delta);
          if (aligned > Math.PI * 0.38) continue;
          headingPenalty = aligned * aligned * 16;
        }
        const distance = segment.from + (segment.to - segment.from) * t;
        const y = roadSurfaceHeight(segment.road, distance);
        const score = distanceSq + headingPenalty + (Number.isFinite(previousY) && Math.abs(previousY - y) < 1 ? -0.25 : 0);
        if (!best || score < best.score) best = { score, y };
      }
    }
    return best?.y ?? null;
  };
}
const el = (id) => document.getElementById(id);
const container = el('canvas-container');
const status = el('loading-status');
const progress = el('loading-progress');
const boundsOf = (points) => points.reduce((b, [x, z]) => ({
  minX: Math.min(b.minX, x), maxX: Math.max(b.maxX, x), minZ: Math.min(b.minZ, z), maxZ: Math.max(b.maxZ, z)
}), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
const mapRoads = ROADS.map((road) => ({ ...road, bounds: boundsOf(road.points) }));
const mapParks = PARKS.map((park) => ({ ...park, bounds: boundsOf(park.points) }));
const mapExtent = [geo(-6.25, 106.78), geo(-6.12, 106.87)];
const mapBounds = {
  minX: Math.min(...mapExtent.map((p) => p.x)), maxX: Math.max(...mapExtent.map((p) => p.x)),
  minZ: Math.min(...mapExtent.map((p) => p.z)), maxZ: Math.max(...mapExtent.map((p) => p.z))
};
const report = (message, amount) => {
  if (status) status.textContent = message;
  if (progress) progress.style.transform = `scaleX(${Math.max(0, Math.min(100, amount)) / 100})`;
};

function geo(lat, lon) {
  const a = 6378137, e2 = 6.69437999014e-3, phi = ORIGIN.lat * Math.PI / 180;
  const kx = Math.PI / 180 * a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2) * Math.cos(phi);
  const ky = Math.PI / 180 * a * (1 - e2) / (1 - e2 * Math.sin(phi) ** 2) ** 1.5;
  return { x: (lon - ORIGIN.lon) * kx, z: -(lat - ORIGIN.lat) * ky };
}

function drawStreetMap(canvas, center, scale, player, fit = false) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = rect.width, height = rect.height;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0a1118'; ctx.fillRect(0, 0, width, height);
  if (fit) {
    const sx = (width - 50) / Math.max(1, mapBounds.maxX - mapBounds.minX);
    const sy = (height - 155) / Math.max(1, mapBounds.maxZ - mapBounds.minZ);
    scale = Math.max(0.003, Math.min(sx, sy));
    center = { x: (mapBounds.minX + mapBounds.maxX) / 2, z: (mapBounds.minZ + mapBounds.maxZ) / 2 };
  }
  const px = (x) => width * 0.5 + (x - center.x) * scale;
  const py = (z) => height * 0.5 + (z - center.z) * scale;
  const left = center.x - width / (2 * scale), right = center.x + width / (2 * scale);
  const top = center.z - height / (2 * scale), bottom = center.z + height / (2 * scale);
  const visible = (b) => b.maxX >= left && b.minX <= right && b.maxZ >= top && b.minZ <= bottom;
  for (const park of mapParks) {
    if (!visible(park.bounds)) continue;
    if (park.points.length < 4) continue;
    ctx.beginPath(); park.points.forEach(([x, z], i) => i ? ctx.lineTo(px(x), py(z)) : ctx.moveTo(px(x), py(z)));
    ctx.closePath(); ctx.fillStyle = '#193522'; ctx.fill();
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const widths = { motorway: 3.6, trunk: 3, primary: 2.5, secondary: 2, tertiary: 1.6 };
  for (const road of mapRoads) {
    if (road.points.length < 2 || !visible(road.bounds)) continue;
    ctx.beginPath(); road.points.forEach(([x, z], i) => i ? ctx.lineTo(px(x), py(z)) : ctx.moveTo(px(x), py(z)));
    ctx.strokeStyle = ['motorway', 'trunk'].includes(road.type) ? '#8d7d5c' : '#56606c';
    ctx.lineWidth = (widths[road.type] || 1) * Math.max(0.55, Math.min(1.4, scale * 7));
    ctx.stroke();
  }
  if (player) {
    const x = px(player.x), y = py(player.z);
    ctx.beginPath(); ctx.arc(x, y, fit ? 5 : 4, 0, Math.PI * 2); ctx.fillStyle = '#ffca6b'; ctx.fill();
    ctx.strokeStyle = '#fff3d4'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  return { center, scale };
}

function nearestStreetLabel(x, z) {
  let bestName = '', bestDistance = 220 * 220;
  for (const road of mapRoads) {
    if (!road.name || road.bounds.maxX < x - 220 || road.bounds.minX > x + 220 || road.bounds.maxZ < z - 220 || road.bounds.minZ > z + 220) continue;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1], b = road.points[i];
      const dx = b[0] - a[0], dz = b[1] - a[1], len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2));
      const d2 = (x - a[0] - t * dx) ** 2 + (z - a[1] - t * dz) ** 2;
      if (d2 < bestDistance) { bestDistance = d2; bestName = road.name; }
    }
  }
  return bestName || 'Jakarta, Indonesia';
}

function addRoads(group) {
  const cellSize = 600;
  const cells = new Map();
  for (const road of ROADS) {
    const width = ROAD_WIDTHS[road.type] || 7;
    const distances = [0];
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1], b = road.points[i];
      distances.push(distances[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const elevatedRoad = { ...road, length: distances.at(-1) || 0 };
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1], b = road.points[i];
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ox = -dz / len * width / 2, oz = dx / len * width / 2;
      const steps = roadLayer(elevatedRoad) > 0 ? Math.max(1, Math.ceil(len / 12)) : 1;
      for (let step = 1; step <= steps; step++) {
        const t0 = (step - 1) / steps, t1 = step / steps;
        const x0 = a[0] + dx * t0, z0 = a[1] + dz * t0;
        const x1 = a[0] + dx * t1, z1 = a[1] + dz * t1;
        const y0 = 0.025 + roadSurfaceHeight(elevatedRoad, distances[i - 1] + len * t0);
        const y1 = 0.025 + roadSurfaceHeight(elevatedRoad, distances[i - 1] + len * t1);
        const cx = Math.floor(((x0 + x1) * 0.5) / cellSize), cz = Math.floor(((z0 + z1) * 0.5) / cellSize);
        const key = `${cx},${cz}`;
        let cell = cells.get(key);
        if (!cell) cells.set(key, (cell = { verts: [], indices: [] }));
        const n = cell.verts.length / 3;
        cell.verts.push(x0 + ox, y0, z0 + oz, x0 - ox, y0, z0 - oz,
          x1 + ox, y1, z1 + oz, x1 - ox, y1, z1 - oz);
        cell.indices.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      }
    }
  }
  const material = createRoadSurfaceMaterial();
  for (const [key, cell] of cells) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(cell.verts, 3));
    geometry.setIndex(cell.indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `JakartaRoadNetwork_${key}`;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}

function addParks(group) {
  const material = createParkLawnMaterial(true);
  for (const park of PARKS) {
    if (park.points.length < 4) continue;
    const shape = new THREE.Shape();
    park.points.forEach(([x, z], i) => i ? shape.lineTo(x, -z) : shape.moveTo(x, -z));
    shape.closePath();
    const geometry = new THREE.ShapeGeometry(shape);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, 0.08, 0);
    group.add(new THREE.Mesh(geometry, material));
  }
}

function addJakartaLandmarks(group) {
  const stone = new THREE.MeshStandardMaterial({ color: 0xc8c2ac, roughness: 0.82 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd99d25, metalness: 0.58, roughness: 0.35 });
  const monas = geo(-6.1754, 106.8272);
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(78, 1.8, 78), new THREE.MeshStandardMaterial({ color: 0x9b978a }));
  plinth.position.set(monas.x, 0.9, monas.z); group.add(plinth);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(24, 28, 9, 12), stone);
  base.position.set(monas.x, 4.5, monas.z); group.add(base);
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(7, 13, 104, 12), stone);
  tower.position.set(monas.x, 61, monas.z); group.add(tower);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(9, 19, 10), gold);
  flame.position.set(monas.x, 123, monas.z); group.add(flame);

  const bundaran = geo(-6.1951, 106.8231);
  const pool = new THREE.Mesh(new THREE.CylinderGeometry(35, 35, 0.65, 48), new THREE.MeshStandardMaterial({ color: 0x4b8d99, metalness: 0.24, roughness: 0.26 }));
  pool.position.set(bundaran.x, 0.38, bundaran.z); group.add(pool);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(39, 1.2, 8, 64), stone);
  ring.rotation.x = Math.PI / 2; ring.position.set(bundaran.x, 0.8, bundaran.z); group.add(ring);
  return { monas, bundaran };
}

// Ambient city life uses the same surveyed OSM road paths as the rendered map. Keep it instanced so
// a useful amount of traffic and pedestrians costs only a handful of draw calls.
function createJakartaLife(scene, controllerManager) {
  const paths = ROADS.map((road) => {
    const points = road.points;
    if (points.length < 2) return null;
    const lengths = [0];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of points) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const length = lengths.at(-1);
    if (length < 85) return null;
    return { points, lengths, length, minX, maxX, minZ, maxZ, type: road.type,
      layer: roadLayer(road), bridge: road.bridge, tunnel: road.tunnel };
  }).filter(Boolean);
  const sample = (path, distance, reverse = false) => {
    const d = reverse ? path.length - distance : distance;
    let lo = 1, hi = path.lengths.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (path.lengths[mid] < d) lo = mid + 1; else hi = mid; }
    const i = Math.max(1, lo), a = path.points[i - 1], b = path.points[i];
    const span = Math.max(0.001, path.lengths[i] - path.lengths[i - 1]);
    const t = Math.max(0, Math.min(1, (d - path.lengths[i - 1]) / span));
    let dx = (b[0] - a[0]) / span, dz = (b[1] - a[1]) / span;
    if (reverse) { dx = -dx; dz = -dz; }
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx, dz, y: roadSurfaceHeight(path, d) };
  };
  function nearbyRoutes(x, z, radius = 850, limit = 24, accept = () => true) {
    const nearby = [];
    const radiusSq = radius * radius;
    for (const path of paths) {
      if (!accept(path)) continue;
      const bx = Math.max(path.minX - x, 0, x - path.maxX), bz = Math.max(path.minZ - z, 0, z - path.maxZ);
      if (bx * bx + bz * bz > radiusSq) continue;
      let bestDistance = Infinity, along = 0;
      for (let i = 1; i < path.points.length; i++) {
        const a = path.points[i - 1], b = path.points[i], dx = b[0] - a[0], dz = b[1] - a[1];
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 0.01) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / lenSq));
        const d2 = (x - a[0] - t * dx) ** 2 + (z - a[1] - t * dz) ** 2;
        if (d2 < bestDistance) { bestDistance = d2; along = path.lengths[i - 1] + t * Math.sqrt(lenSq); }
      }
      if (bestDistance <= radiusSq) nearby.push({ path, along, distanceSq: bestDistance });
    }
    nearby.sort((a, b) => a.distanceSq - b.distanceSq);
    return nearby.slice(0, limit);
  }

  const carCount = 200;
  let activeCarCount = carCount;
  const carGroup = new THREE.Group(); carGroup.name = 'JakartaAmbientTraffic'; scene.add(carGroup);
  const bodyKinds = ['sedan', 'suv', 'minivan', 'van'];
  const bodyCount = Object.fromEntries(bodyKinds.map((kind) => [kind, 0]));
  const vehicleKind = (i) => i % 100 < 47 ? 'sedan' : i % 100 < 72 ? 'suv' : i % 100 < 97 ? 'minivan' : 'van';
  for (let i = 0; i < carCount; i++) bodyCount[vehicleKind(i)]++;
  const carBodies = {};
  const carMeshes = [];
  const jakartaPaint = [0x171b20, 0xf0f0ed, 0xaab0b6, 0x747a81, 0x293d62, 0x7a2027, 0xc5a55b, 0x101112, 0xe4e5e3, 0x4a6260];
  for (const kind of bodyKinds) {
    const spec = BODY_SPECS[kind], count = bodyCount[kind];
    const material = createLoftedCarMaterial(spec);
    const makeBody = (geometry) => {
      geometry.setAttribute('paintColor', new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3));
      geometry.setAttribute('carState', new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4));
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      carGroup.add(mesh); carMeshes.push(mesh);
      return mesh;
    };
    carBodies[kind] = { near: makeBody(buildCarGeometry(spec, false)), far: makeBody(buildCarProxyGeometry(spec)) };
  }
  const wheelStyles = new THREE.InstancedBufferAttribute(new Float32Array(carCount * 4), 1);
  const wheelLeftGeo = buildSteerableWheelGeo(BODY_SPECS.sedan, -1);
  const wheelRightGeo = buildSteerableWheelGeo(BODY_SPECS.sedan, 1);
  wheelLeftGeo.setAttribute('wheelStyle', wheelStyles); wheelRightGeo.setAttribute('wheelStyle', wheelStyles);
  const wheelMaterial = createCarWheelMaterial({ instanced: true });
  const wheelLeft = new THREE.InstancedMesh(wheelLeftGeo, wheelMaterial, carCount * 2);
  const wheelRight = new THREE.InstancedMesh(wheelRightGeo, wheelMaterial, carCount * 2);
  for (const mesh of [wheelLeft, wheelRight]) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true; carGroup.add(mesh);
  }
  const cars = Array.from({ length: carCount }, (_, i) => {
    const kind = vehicleKind(i), color = new THREE.Color(jakartaPaint[(i * 7 + Math.floor(i / 4)) % jakartaPaint.length]);
    const style = withCarSeed(carStyleCode({ metallic: i % 3 ? 1 : 0, trim: i % 4, wheel: (i + 1) % 4 }), i * 97 + 13);
    const paint = [color.r, color.g, color.b];
    return { id: i, path: null, distance: 0, reverse: false, laneOffset: 0, x: 0, z: 0, yaw: 0, yawOffset: 0,
      speed: 3.5 + (i % 7) * 0.62, acc: 0, edge: { axisIndex: 0, to: { signal: null } }, driver: { a: 2 },
      gap: 30, leaderSpeed: 8, conn: null, yielding: false, wait: 0, warning: false, isPolice: false, bus: false,
      bodyType: kind, engine: kind === 'suv' || kind === 'van' ? 'suv' : 'sedan', paint, style, wheelSpin: i * 1.7, steer: 0 };
  });

  const pedCount = 480;
  let activePedCount = pedCount;
  const crowd = new PersonCrowd(pedCount, { farDistance: 105, castShadow: false });
  crowd.meshes.forEach((mesh) => scene.add(mesh));
  const peds = Array.from({ length: pedCount }, (_, i) => {
    const rig = new PersonRig({ seed: 203 + i * 9.7, scale: 0.91 + (i % 6) * 0.035, female: i % 3 === 0, girth: 0.9 + (i % 4) * 0.06, hair: (i % 5) * 0.12 });
    return { id: { id: `jakarta-ped-${i}` }, path: null, distance: 0, reverse: false, side: 0, x: 0, z: 0, ax: 0, az: 0, ux: 0, uz: 1,
      len: 1, v: 1.05 + (i % 5) * 0.1, placed: false, node: null, rigElapsed: 0, rig };
  });
  const dummy = new THREE.Object3D();
  let spawnCenter = { x: Infinity, z: Infinity };
  const sidewalkOffset = (path) => (ROAD_WIDTHS[path.type] || 7) * 0.5 + 2.25;
  function populateAround(x, z) {
    const localRoutes = nearbyRoutes(x, z, 850, 28);
    if (!localRoutes.length) return;
    for (let i = 0; i < activeCarCount; i++) {
      const routeSlot = localRoutes[i % localRoutes.length], lane = i % 2 ? 1 : -1;
      const slot = Math.floor(i / localRoutes.length);
      const distance = ((routeSlot.along + 15 + slot * 22) % routeSlot.path.length + routeSlot.path.length) % routeSlot.path.length;
      const car = cars[i];
      car.path = routeSlot.path; car.distance = distance; car.reverse = i % 2 === 1; car.laneOffset = lane * 1.65;
      const pose = sample(car.path, car.distance, car.reverse);
      car.x = pose.x + pose.dz * car.laneOffset; car.y = pose.y; car.z = pose.z - pose.dx * car.laneOffset; car.yaw = Math.atan2(pose.dx, pose.dz);
    }
    const footRoutes = nearbyRoutes(x, z, 1200, 28, (path) => PEDESTRIAN_ROAD_TYPES.has(path.type) && path.length > 140);
    if (!footRoutes.length) return;
    for (let i = 0; i < activePedCount; i++) {
      const routeSlot = footRoutes[i % footRoutes.length];
      const distance = ((routeSlot.along + 12 + Math.floor(i / footRoutes.length) * 13) % routeSlot.path.length + routeSlot.path.length) % routeSlot.path.length;
      const reverse = i % 2 === 0, side = i % 4 < 2 ? 1 : -1, pose = sample(routeSlot.path, distance, reverse);
      const ped = peds[i];
      ped.path = routeSlot.path; ped.distance = distance; ped.reverse = reverse; ped.side = side; ped.sidewalkOffset = sidewalkOffset(routeSlot.path);
      ped.x = pose.x + pose.dz * side * ped.sidewalkOffset; ped.y = pose.y; ped.z = pose.z - pose.dx * side * ped.sidewalkOffset;
      ped.ax = ped.x; ped.az = ped.z; ped.ux = pose.dx; ped.uz = pose.dz; ped.len = routeSlot.path.length; ped.placed = true;
      ped.rig.reset(ped.x, ped.z, Math.atan2(pose.dx, pose.dz), () => ped.y, ped);
    }
    spawnCenter = { x, z };
  }
  function update(dt, camera) {
    const p = controllerManager.getActiveEntity().position;
    if (!Number.isFinite(spawnCenter.x) || Math.hypot(p.x - spawnCenter.x, p.z - spawnCenter.z) > 420) populateAround(p.x, p.z);
    const nearCounts = Object.fromEntries(bodyKinds.map((kind) => [kind, 0]));
    const farCounts = Object.fromEntries(bodyKinds.map((kind) => [kind, 0]));
    let wheelCount = 0;
    for (const mesh of carMeshes) mesh.count = 0;
    for (let i = 0; i < activeCarCount; i++) {
      const car = cars[i];
      if (!car.path) continue;
      car.distance += car.speed * dt;
      if (car.distance >= car.path.length) car.distance %= car.path.length;
      const pose = sample(car.path, car.distance, car.reverse);
      car.x = pose.x + pose.dz * car.laneOffset; car.y = pose.y; car.z = pose.z - pose.dx * car.laneOffset; car.yaw = Math.atan2(pose.dx, pose.dz);
      const distance = Math.hypot(car.x - p.x, car.z - p.z);
      if (distance > 3000) continue;
      const near = distance < 170, kind = car.bodyType, lod = near ? 'near' : 'far';
      const mesh = carBodies[kind][lod], slot = near ? nearCounts[kind]++ : farCounts[kind]++;
      const ahead = sample(car.path, Math.min(car.distance + 4, car.path.length - 0.01), car.reverse);
      const pitch = Math.atan2(ahead.y - pose.y, 4);
      dummy.position.set(car.x, car.y, car.z); dummy.rotation.set(pitch, car.yaw, 0, 'YXZ'); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);
      const paint = mesh.geometry.attributes.paintColor.array, state = mesh.geometry.attributes.carState.array;
      paint.set(car.paint, slot * 3); state.set([car.speed < 0.5 ? 1 : 0, 0, 0, car.style], slot * 4);
      if (near) {
        const spec = BODY_SPECS[kind], wheelIndex = wheelCount++;
        car.wheelSpin += car.speed * dt / spec.wheelRadius;
        const nextPose = sample(car.path, Math.min(car.distance + 3, car.path.length - 0.01), car.reverse);
        let steer = Math.atan2(nextPose.dx, nextPose.dz) - car.yaw;
        steer -= Math.round(steer / (Math.PI * 2)) * Math.PI * 2;
        car.steer = Math.max(-0.55, Math.min(0.55, steer));
        const sinY = Math.sin(car.yaw), cosY = Math.cos(car.yaw), scale = spec.wheelRadius / BODY_SPECS.sedan.wheelRadius;
        wheelStyles.array.fill(car.style, wheelIndex * 2, wheelIndex * 2 + 2);
        for (let w = 0; w < 2; w++) {
          const wz = w === 0 ? spec.wheelZ : -spec.wheelZ;
          dummy.scale.setScalar(scale); dummy.rotation.set(car.wheelSpin + w * 0.55, car.yaw + (w === 0 ? car.steer : 0), 0, 'YXZ');
          dummy.position.set(car.x - spec.wheelX * cosY + wz * sinY, car.y + spec.wheelRadius, car.z + spec.wheelX * sinY + wz * cosY);
          dummy.updateMatrix(); wheelLeft.setMatrixAt(wheelIndex * 2 + w, dummy.matrix);
          dummy.position.set(car.x + spec.wheelX * cosY + wz * sinY, car.y + spec.wheelRadius, car.z - spec.wheelX * sinY + wz * cosY);
          dummy.updateMatrix(); wheelRight.setMatrixAt(wheelIndex * 2 + w, dummy.matrix);
        }
      }
    }
    for (const kind of bodyKinds) for (const lod of ['near', 'far']) {
      const mesh = carBodies[kind][lod];
      mesh.count = lod === 'near' ? nearCounts[kind] : farCounts[kind];
      if (mesh.count) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.geometry.attributes.paintColor.needsUpdate = mesh.geometry.attributes.carState.needsUpdate = true;
      }
    }
    wheelLeft.count = wheelRight.count = wheelCount * 2;
    if (wheelCount) {
      wheelLeft.instanceMatrix.needsUpdate = wheelRight.instanceMatrix.needsUpdate = true;
      wheelStyles.needsUpdate = true;
    }
    crowd.begin();
    for (let i = 0; i < activePedCount; i++) {
      const ped = peds[i];
      if (!ped.path) continue;
      ped.distance = (ped.distance + ped.v * dt) % ped.path.length;
      const pose = sample(ped.path, ped.distance, ped.reverse);
      ped.x = pose.x + pose.dz * ped.side * ped.sidewalkOffset; ped.y = pose.y; ped.z = pose.z - pose.dx * ped.side * ped.sidewalkOffset; ped.ux = pose.dx; ped.uz = pose.dz;
      const d = Math.hypot(ped.x - camera.position.x, ped.z - camera.position.z);
      if (d < 420) {
        // Distant pedestrians remain visible, but expensive IK animation runs less often as they get farther away.
        ped.rigElapsed += dt;
        const rigInterval = d < 120 ? 0 : d < 240 ? 0.075 : 0.18;
        if (ped.rigElapsed >= rigInterval) {
          const rigDt = Math.min(ped.rigElapsed, 0.2);
          ped.rigElapsed = 0;
          ped.rig.update(rigDt, ped.x, ped.z, Math.atan2(pose.dx, pose.dz), () => ped.y + 0.22, ped, 0, true);
        }
        crowd.add(ped.rig, d);
      } else ped.rig.placed = false;
    }
    crowd.end();
  }
  const initialPosition = controllerManager.getActiveEntity().position;
  populateAround(initialPosition.x, initialPosition.z);
  function setPopulationScale(scale) {
    activeCarCount = Math.max(80, Math.floor(carCount * scale));
    activePedCount = Math.max(160, Math.floor(pedCount * scale));
  }
  return { cars, peds, update, setPopulationScale };
}

function buildBuildingMeshes(city) {
  const materials = [
    createPreWarBuildingMaterial({ stoneColor: 0xd0bd9e, trimColor: 0x887b69, windowGlassColor: 0x24333b, floorHeight: 3.4, seed: 12.4, footprintLocal: true }),
    createPreWarBuildingMaterial({ stoneColor: 0xc28b68, trimColor: 0x805744, windowGlassColor: 0x1c2c35, floorHeight: 3.3, seed: 27.8, footprintLocal: true }),
    createCurtainWallMaterial({ glassTint: 0x1d4b5a, frameTint: 0x89978e, windowWidth: 2.9, floorHeight: 3.9, reflectivity: 0.88, seed: 63.5, footprintLocal: true }),
    createCurtainWallMaterial({ glassTint: 0x263d43, frameTint: 0x756b57, windowWidth: 2.6, floorHeight: 3.7, reflectivity: 0.83, seed: 81.9, footprintLocal: true })
  ];
  const detailZones = [
    [-6.1951, 106.8231, 1400], // Sudirman–Thamrin
    [-6.1754, 106.8272, 600],  // Monas
    [-6.1352, 106.8133, 750],  // Kota Tua
    [-6.2185, 106.8022, 650],  // GBK / Senayan
    [-6.243, 106.799, 550],    // Blok M
    [-6.196, 106.835, 550]     // Menteng
  ].map(([lat, lon, radius]) => ({ ...geo(lat, lon), radius }));
  const records = [];
  const distant = [];
  REAL_BUILDINGS.forEach((building, i) => {
    const record = {
      ...building,
      seed: i * 29 + 1,
      tone: ((i * 47) % 101) / 100,
      storefronts: building.height >= 7 && i % 3 !== 0,
      awnings: []
    };
    const detailed = detailZones.some((zone) => Math.hypot(record.cx - zone.x, record.cz - zone.z) <= zone.radius);
    (detailed ? records : distant).push(record);
  });
  const buckets = materials.map(() => []);
  for (const building of records) {
    const i = building.height >= 45 ? 2 : building.height >= 22 ? 3 : building.year > 0 && building.year < 1980 ? 1 : 0;
    buckets[i].push(building);
  }
  const facades = createBuildingFootprints(buckets.map((items, i) => ({ material: materials[i], records: items })), null, 450);
  facades.name = 'JakartaSurveyedBuildings';
  city.add(facades);

  // Keep the full OSM city footprint without loading hundreds of thousands of facade quads at once.
  // Near the named districts the original textured TSL buildings are used; outer districts use instanced skyline blocks.
  if (distant.length) {
    const palettes = [new THREE.Color(0xc8b99f), new THREE.Color(0xa96c51), new THREE.Color(0x416271), new THREE.Color(0x53676b)];
    const cells = new Map();
    for (const b of distant) {
      const key = `${Math.floor(b.cx / 800)},${Math.floor(b.cz / 800)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(b);
    }
    const coarseGroup = new THREE.Group(); coarseGroup.name = 'JakartaDistantCityBlocks'; city.add(coarseGroup);
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.76, metalness: 0.08 });
    const dummy = new THREE.Object3D(), color = new THREE.Color();
    for (const [key, items] of cells) {
      const coarse = new THREE.InstancedMesh(unitBox, material, items.length);
      coarse.name = `JakartaDistantBlocks_${key}`;
      items.forEach((b, i) => {
        const width = Math.max(2.5, b.maxX - b.minX), depth = Math.max(2.5, b.maxZ - b.minZ);
        dummy.position.set(b.cx, b.height * 0.5, b.cz); dummy.scale.set(width, b.height, depth); dummy.updateMatrix();
        coarse.setMatrixAt(i, dummy.matrix);
        const style = b.height >= 45 ? 2 : b.height >= 22 ? 3 : b.year > 0 && b.year < 1980 ? 1 : 0;
        color.copy(palettes[style]).multiplyScalar(0.9 + b.tone * 0.18); coarse.setColorAt(i, color);
      });
      coarse.instanceMatrix.needsUpdate = true;
      if (coarse.instanceColor) coarse.instanceColor.needsUpdate = true;
      // These simple skyline blocks are far LOD; keep them out of shadow passes.
      coarse.castShadow = coarse.receiveShadow = false;
      coarse.computeBoundingSphere();
      coarseGroup.add(coarse);
    }
  }
}

function spawnPlayer(manager, locations) {
  const h = locations.bundaran;
  const spots = {
    person: [h.x - 55, h.z + 10, 0],
    car: [h.x + 55, h.z + 10, 0],
    cyclist: [h.x + 15, h.z + 65, 0],
    helicopter: [h.x - 45, h.z - 55, 88]
  };
  for (const mode of ['person', 'car', 'cyclist', 'helicopter']) {
    manager.setMode(mode);
    manager.teleportActiveTo(...spots[mode]);
  }
  manager.setMode('car');
}

async function start() {
  try {
    report('Menyiapkan kota dan kendaraan…', 8);
    // Keep MSAA off and cap the internal resolution to reduce GPU fill and memory bandwidth.
    const renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance' });
    const maxPixelRatio = Math.min(devicePixelRatio || 1, 0.85);
    let pixelRatio = maxPixelRatio;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.lighting = new ClusteredLighting(256, 32, 28, 48);
    await renderer.init();
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const lightingSystem = new LightingSystem(scene, renderer, { shadowMapSize: 1536 });

    report('Membangun jalan, taman, dan gedung Jakarta…', 18);
    const city = new THREE.Group(); city.name = 'Jakarta'; scene.add(city);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(20000, 20000), new THREE.MeshStandardMaterial({ color: 0x837f71, roughness: 0.96 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.12; ground.receiveShadow = true; city.add(ground);
    addRoads(city); addParks(city);
    const landmarks = addJakartaLandmarks(city);
    buildBuildingMeshes(city);

    report('Menyiapkan pemain dan lalu lintas…', 72);
    const colliders = REAL_BUILDINGS.map((b) => ({
      minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ, maxY: b.height, polygon: b.polygons[0]
    }));
    const controllerManager = new ThirdPersonControllerManager(scene, colliders);
    controllerManager.roadElevationAt = createRoadElevationLookup();
    spawnPlayer(controllerManager, landmarks);
    const cameraSystem = new CameraSystem(renderer.domElement, controllerManager);
    cameraSystem.setCameraPreset('chase', true);
    const touchControls = new TouchControls(controllerManager);
    const trafficSystem = { cars: [], buses: [], peds: [], setCollisionListener() {} };
    const highwayTraffic = { cars: [] };
    const streetDetails = { audioSignals: [] };
    const cityLife = createJakartaLife(scene, controllerManager);
    trafficSystem.cars = cityLife.cars;
    trafficSystem.peds = cityLife.peds;
    const soundButton = el('btn-sound');
    const audioSystem = new CityAudioSystem({ controllerManager, trafficSystem, highwayTraffic, streetDetails }, {
      onStateChange: () => {
        if (!soundButton) return;
        soundButton.disabled = !audioSystem.supported;
        soundButton.setAttribute('aria-pressed', String(audioSystem.enabled));
        soundButton.setAttribute('aria-label', audioSystem.enabled ? 'Mute sound' : 'Enable sound');
        soundButton.title = audioSystem.supported ? `${audioSystem.enabled ? 'Mute' : 'Enable'} sound [N]` : 'Web Audio is unavailable';
        soundButton.querySelector('use')?.setAttribute('href', audioSystem.enabled ? '#i-sound' : '#i-sound-off');
      }
    });
    if (soundButton) {
      soundButton.disabled = !audioSystem.supported;
      soundButton.setAttribute('aria-pressed', String(audioSystem.enabled));
      soundButton.querySelector('use')?.setAttribute('href', audioSystem.enabled ? '#i-sound' : '#i-sound-off');
    }

    const treeSites = Array.from({ length: REAL_TREES.length / 2 }, (_, i) => ({
      x: REAL_TREES[i * 2], y: 0, z: REAL_TREES[i * 2 + 1], scale: 0.8 + (i % 7) * 0.07, species: i % 3, tier: 1
    }));
    const treeField = createTreeField(scene, treeSites, colliders, { castShadow: false });
    city.add(treeField.group);
    const lowPerformanceCullables = [];
    city.updateMatrixWorld(true);
    city.traverse((object) => {
      if (!object.isMesh || !(object.name.startsWith('JakartaRoadNetwork_')
        || object.name.startsWith('JakartaDistantBlocks_')
        || object.name.startsWith('SurveyedBuildingChunk')
        || object.name.startsWith('SurveyedStorefrontChunk'))) return;
      if (object.isInstancedMesh) {
        if (!object.boundingSphere) object.computeBoundingSphere();
      } else if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
      const sphere = object.isInstancedMesh ? object.boundingSphere : object.geometry.boundingSphere;
      const center = sphere.center.clone().applyMatrix4(object.matrixWorld);
      const radius = sphere.radius * object.matrixWorld.getMaxScaleOnAxis();
      lowPerformanceCullables.push({ object, x: center.x, y: center.y, z: center.z, radius });
    });

    const modeButtons = document.querySelectorAll('[data-mode]');
    const cameraButtons = document.querySelectorAll('[data-camera]');
    const timeButtons = document.querySelectorAll('[data-time]');
    const teleportButtons = document.querySelectorAll('[data-teleport]');
    const modeLabels = { person: 'Pejalan kaki', car: 'Jakarta Yellow Taxi', cyclist: 'Sepeda', helicopter: 'Helikopter' };
    const scenic = {
      centralPark: { pos: geo(-6.1937, 106.8322), look: geo(-6.1754, 106.8272) },
      fifthAve: { pos: geo(-6.1951, 106.8231), look: geo(-6.205, 106.82) },
      timesSquare: { pos: geo(-6.172, 106.829), look: geo(-6.1754, 106.8272) },
      chryslerGCT: { pos: geo(-6.1352, 106.8133), look: geo(-6.138, 106.815) },
      observatory: { pos: geo(-6.195, 106.825), look: geo(-6.18, 106.82), height: 520 },
      bryantPark: { pos: geo(-6.191, 106.835), look: geo(-6.1754, 106.8272) },
      waterfront: { pos: geo(-6.12, 106.84), look: geo(-6.1754, 106.8272) }
    };
    const landmarkLocations = {
      monas: geo(-6.1754, 106.8272), kotatua: geo(-6.1352, 106.8133), bundaran: geo(-6.1951, 106.8231),
      gbk: geo(-6.2185, 106.8022), blokm: geo(-6.243, 106.799), thamrin: geo(-6.1907, 106.823),
      menteng: geo(-6.196, 106.835), kebayoran: geo(-6.235, 106.797)
    };
    const modeElement = el('hud-active-mode');
    const controlsElement = el('hud-controls-hint');
    const speedElement = el('hud-speed');
    const altitudeElement = el('hud-altitude');
    const cameraElement = el('hud-active-camera');
    const modeSwitch = el('mode-switch');
    const controlHints = {
      person: [[['W', 'S'], 'Walk / Run'], [['A', 'D'], 'Turn'], [['Space'], 'Jump'], [['Drag'], 'Orbit']],
      car: [[['W', 'S'], 'Drive / Reverse'], [['A', 'D'], 'Steer'], [['B'], 'Horn'], [['Drag'], 'Orbit']],
      cyclist: [[['W', 'S'], 'Pedal / Brake'], [['Space'], 'Brake'], [['A', 'D'], 'Lean & Turn'], [['Drag'], 'Orbit']],
      helicopter: [[['W', 'S'], 'Pitch'], [['A', 'D'], 'Yaw'], [['Space', 'E'], 'Ascend'], [['Q', 'C'], 'Descend']]
    };
    const renderControlHints = (mode) => {
      if (!controlsElement) return;
      const items = (controlHints[mode] || []).map(([keys, action]) => {
        const item = document.createElement('span'); item.className = 'hint';
        for (const key of keys) { const kbd = document.createElement('kbd'); kbd.textContent = key; item.appendChild(kbd); }
        const label = document.createElement('span'); label.className = 'hint-label'; label.textContent = action; item.appendChild(label);
        return item;
      });
      controlsElement.replaceChildren(...items);
    };
    touchControls.onAvailabilityChange = () => {
      const active = modeSwitch?.querySelector('.mode-btn.active');
      if (!active) return;
      modeSwitch.style.setProperty('--ind-x', `${active.offsetLeft}px`);
      modeSwitch.style.setProperty('--ind-w', `${active.offsetWidth}px`);
    };
    const loading = el('loading-overlay');
    if (loading?.querySelector('.loader-bullet')) loading.querySelector('.loader-bullet').textContent = 'JKT';
    if (loading?.querySelector('.loader-title')) loading.querySelector('.loader-title').textContent = 'Slop Jakarta';
    function selectMode(mode) {
      if (!controllerManager.entities[mode]) return;
      controllerManager.resetInput(); controllerManager.setMode(mode);
      touchControls.setMode(mode);
      gamepadControls.reset();
      cameraSystem.setCameraPreset('chase', true); cameraSystem.resetOrbit();
      cameraSystem.jakartaScenic = null;
      cameraButtons.forEach((button) => button.classList.toggle('active', button.dataset.camera === 'chase'));
      if (cameraElement) cameraElement.textContent = '3rd-Person Chase';
      modeButtons.forEach((button) => button.classList.toggle('active', button.dataset.mode === mode));
      touchControls.onAvailabilityChange?.();
      document.body.dataset.mode = mode;
      if (modeElement) modeElement.textContent = modeLabels[mode];
      renderControlHints(mode);
    }
    modeButtons.forEach((button) => button.addEventListener('click', () => selectMode(button.dataset.mode)));
    teleportButtons.forEach((button) => button.addEventListener('click', () => {
      const p = landmarkLocations[button.dataset.teleport] || landmarks.bundaran;
      controllerManager.teleportActiveTo(p.x + 48, p.z + 46, Math.PI);
      cameraSystem.resetForTeleport();
      cameraSystem.jakartaScenic = null;
      el('teleport-popover')?.hidePopover?.();
    }));
    function selectCamera(id) {
      cameraSystem.setCameraPreset(id, true);
      cameraButtons.forEach((button) => button.classList.toggle('active', button.dataset.camera === id));
      if (cameraElement) cameraElement.textContent = cameraButtons.find((button) => button.dataset.camera === id)?.querySelector('.pop-name')?.textContent || id;
      cameraSystem.jakartaScenic = scenic[id] || null;
    }
    cameraButtons.forEach((button) => button.addEventListener('click', () => selectCamera(button.dataset.camera)));
    for (const button of document.querySelectorAll('#cam-prev, #cam-next')) button.addEventListener('click', () => {
      const order = ['chase', 'action', 'pov', 'centralPark', 'fifthAve', 'timesSquare', 'chryslerGCT', 'observatory', 'bryantPark', 'waterfront', 'drone'];
      const i = order.indexOf(cameraSystem.activePresetId), step = button.id === 'cam-next' ? 1 : -1;
      selectCamera(order[(i + step + order.length) % order.length]);
    });
    const reset = () => {
      const p = landmarks.bundaran;
      controllerManager.teleportActiveTo(p.x + 55, p.z + 10, Math.PI);
      cameraSystem.resetForTeleport();
      cameraSystem.jakartaScenic = null;
    };
    el('btn-reset-player')?.addEventListener('click', reset);
    el('btn-reset')?.addEventListener('click', reset);
    const fullMap = el('fullmap-modal'), fullMapCanvas = el('fullmap-canvas'), miniMapCanvas = el('minimap-canvas');
    let fullMapCenter = null, fullMapScale = 1, mapPointer = null;
    const fitFullMap = () => {
      const fitted = drawStreetMap(fullMapCanvas, null, 1, controllerManager.getActiveEntity().position, true);
      if (fitted) { fullMapCenter = fitted.center; fullMapScale = fitted.scale; }
    };
    const drawFullMap = () => drawStreetMap(fullMapCanvas, fullMapCenter || { x: 0, z: 0 }, fullMapScale, controllerManager.getActiveEntity().position);
    const toggleFullMap = (show) => {
      fullMap?.classList.toggle('hidden', !show);
      touchControls.reset(); touchControls.setEnabled(!show);
      if (show) { requestAnimationFrame(() => { fitFullMap(); drawFullMap(); }); cameraSystem.resetOrbit(); }
    };
    const gamepadControls = new GamepadControls(controllerManager, cameraSystem, {
      onCycleMode: (step) => {
        const modes = ['person', 'car', 'cyclist', 'helicopter'];
        const i = modes.indexOf(controllerManager.activeMode);
        selectMode(modes[(i + step + modes.length) % modes.length]);
      },
      onCycleCamera: (step) => {
        const order = ['chase', 'action', 'pov', 'centralPark', 'fifthAve', 'timesSquare', 'chryslerGCT', 'observatory', 'bryantPark', 'waterfront', 'drone'];
        const i = order.indexOf(cameraSystem.activePresetId);
        selectCamera(order[(i + step + order.length) % order.length]);
      },
      onToggleMap: () => toggleFullMap(fullMap?.classList.contains('hidden')),
      onCloseMap: () => toggleFullMap(false)
    });
    el('btn-open-map')?.addEventListener('click', () => toggleFullMap(fullMap?.classList.contains('hidden')));
    el('close-fullmap-btn')?.addEventListener('click', () => toggleFullMap(false));
    el('map-view-all')?.addEventListener('click', fitFullMap);
    el('map-center-player')?.addEventListener('click', () => {
      const p = controllerManager.getActiveEntity().position; fullMapCenter = { x: p.x, z: p.z }; drawFullMap();
    });
    el('map-zoom-in')?.addEventListener('click', () => { fullMapScale = Math.min(2.5, fullMapScale * 1.35); drawFullMap(); });
    el('map-zoom-out')?.addEventListener('click', () => { fullMapScale = Math.max(0.003, fullMapScale / 1.35); drawFullMap(); });
    fullMapCanvas?.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.fullmap-header, .map-controls, .fullmap-footer, .fullmap-legend')) return;
      mapPointer = { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, dragged: false };
      fullMapCanvas.setPointerCapture(event.pointerId);
    });
    fullMapCanvas?.addEventListener('pointermove', (event) => {
      if (!mapPointer) return;
      const dx = event.clientX - mapPointer.x, dy = event.clientY - mapPointer.y;
      if (Math.hypot(event.clientX - mapPointer.startX, event.clientY - mapPointer.startY) > 4) mapPointer.dragged = true;
      mapPointer.x = event.clientX; mapPointer.y = event.clientY;
      fullMapCenter ||= { x: 0, z: 0 };
      fullMapCenter.x -= dx / fullMapScale; fullMapCenter.z -= dy / fullMapScale;
      drawFullMap();
    });
    fullMapCanvas?.addEventListener('pointerup', (event) => {
      if (!mapPointer) return;
      if (!mapPointer.dragged) {
        const rect = fullMapCanvas.getBoundingClientRect(), center = fullMapCenter || { x: 0, z: 0 };
        const x = center.x + (event.clientX - rect.left - rect.width / 2) / fullMapScale;
        const z = center.z + (event.clientY - rect.top - rect.height / 2) / fullMapScale;
        controllerManager.teleportActiveTo(x, z, Math.PI); cameraSystem.resetForTeleport(); toggleFullMap(false);
      }
      mapPointer = null;
    });
    fullMapCanvas?.addEventListener('wheel', (event) => {
      event.preventDefault(); fullMapScale = Math.max(0.003, Math.min(2.5, fullMapScale * (event.deltaY < 0 ? 1.12 : 1 / 1.12))); drawFullMap();
    }, { passive: false });
    el('fullmap-search')?.addEventListener('change', (event) => {
      const query = event.target.value.trim().toLowerCase(); if (!query) return;
      const road = ROADS.find((entry) => entry.name.toLowerCase().includes(query));
      const point = road?.points[Math.floor((road.points.length - 1) / 2)];
      const landmark = Object.keys(landmarkLocations).find((key) => key.includes(query));
      if (point) {
        fullMapCenter = { x: point[0], z: point[1] }; fullMapScale = Math.max(fullMapScale, 0.22); drawFullMap();
        el('fullmap-player-info').textContent = road.name || 'Jakarta, Indonesia';
      } else if (landmark) { fullMapCenter = landmarkLocations[landmark]; fullMapScale = Math.max(fullMapScale, 0.22); drawFullMap(); }
    });
    timeButtons.forEach((button) => button.addEventListener('click', () => {
      lightingSystem.transitionTo(button.dataset.time, 1.8);
      timeButtons.forEach((item) => item.classList.toggle('active', item === button));
    }));
    const hudToggle = el('btn-toggle-hud');
    hudToggle?.addEventListener('click', () => {
      document.body.classList.toggle('hud-minimized');
      const minimized = document.body.classList.contains('hud-minimized');
      hudToggle.setAttribute('aria-pressed', String(minimized));
      hudToggle.setAttribute('aria-label', minimized ? 'Show HUD' : 'Hide HUD');
      hudToggle.title = minimized ? 'Show the HUD [H]' : 'Clean view: hide the HUD [H]';
    });
    soundButton?.addEventListener('click', () => audioSystem.setEnabled(!audioSystem.enabled));
    window.addEventListener('pagehide', () => audioSystem.dispose());
    window.addEventListener('keydown', (event) => {
      if (event.repeat || event.target?.matches('input,select,textarea')) return;
      if (event.code === 'Escape') toggleFullMap(false);
      if (event.key.toLowerCase() === 'm') toggleFullMap(fullMap?.classList.contains('hidden'));
      if (event.key.toLowerCase() === 'h') hudToggle?.click();
      if (event.key.toLowerCase() === 'n') audioSystem.setEnabled(!audioSystem.enabled);
      const mode = { Digit1: 'person', Digit2: 'car', Digit3: 'cyclist', Digit4: 'helicopter' }[event.code];
      if (mode) selectMode(mode);
      const camera = { Digit5: 'chase', Digit6: 'action', Digit7: 'pov', Digit8: 'fifthAve', Digit9: 'timesSquare', Digit0: 'chryslerGCT' }[event.code];
      if (camera) selectCamera(camera);
      if (event.key.toLowerCase() === 'v') {
        const order = ['chase', 'action', 'pov', 'centralPark', 'fifthAve', 'timesSquare', 'chryslerGCT', 'observatory', 'bryantPark', 'waterfront', 'drone'];
        const i = order.indexOf(cameraSystem.activePresetId), step = event.shiftKey ? -1 : 1;
        selectCamera(order[(i + step + order.length) % order.length]);
      }
    });

    report('Siap bermain — pilih cara menjelajah', 100);
    el('loading-overlay').classList.add('hidden');
    el('fullmap-counts').textContent = `${REAL_BUILDINGS.length.toLocaleString('id-ID')} gedung · ${ROADS.length.toLocaleString('id-ID')} jalan · ${Math.round(REAL_TREES.length / 2).toLocaleString('id-ID')} pohon`;

    let lastTime = performance.now(), elapsed = 0, mapDrawTimer = 0, locationTimer = 0;
    let qualityTimer = 0, fpsUpdateTimer = 0, slowFrames = 0, smoothFrameTime = 1 / 60, fastTime = 0;
    let lowFpsSeconds = 0, lowPerformanceMode = false, lowPerformanceCullTimer = 0;
    renderer.setAnimationLoop((now) => {
      const frameTime = Math.max(0.001, (now - lastTime) / 1000);
      const dt = Math.min(0.05, frameTime);
      lastTime = now; elapsed += dt; mapDrawTimer += dt; locationTimer += dt;
      smoothFrameTime += (frameTime - smoothFrameTime) * 0.08;
      qualityTimer += dt;
      fpsUpdateTimer += dt;
      if (smoothFrameTime > 1 / 24) {
        lowFpsSeconds += dt;
        if (lowFpsSeconds >= 5 && !lowPerformanceMode) {
          cityLife.setPopulationScale(0.55);
          // Shadow cascades are one of the most expensive passes on low-end GPUs.
          lightingSystem.sunLight.castShadow = false;
          pixelRatio = Math.min(pixelRatio, 0.45);
          renderer.setPixelRatio(pixelRatio);
          renderer.setSize(container.clientWidth, container.clientHeight, false);
          lowPerformanceMode = true;
        }
      } else lowFpsSeconds = 0;
      if (lowPerformanceMode) {
        lowPerformanceCullTimer += dt;
        if (lowPerformanceCullTimer >= 0.5) {
          lowPerformanceCullTimer = 0;
          const renderRange = controllerManager.activeMode === 'helicopter' ? 5000 : 2200;
          const rangeSq = renderRange * renderRange;
          const cp = cameraSystem.camera.position;
          for (const item of lowPerformanceCullables) {
            const dx = item.x - cp.x, dy = item.y - cp.y, dz = item.z - cp.z;
            const visibleRange = renderRange + item.radius;
            item.object.visible = dx * dx + dy * dy + dz * dz < Math.max(rangeSq, visibleRange * visibleRange);
          }
        }
      }
      if (qualityTimer >= 1) {
        qualityTimer = 0;
        if (smoothFrameTime > 1 / 33) {
          slowFrames++;
          fastTime = 0;
          if (slowFrames >= 1 && pixelRatio > 0.35) {
            pixelRatio = Math.max(0.35, pixelRatio - 0.12);
            renderer.setPixelRatio(pixelRatio);
            renderer.setSize(container.clientWidth, container.clientHeight, false);
            slowFrames = 0;
          }
        } else {
          slowFrames = 0;
          if (smoothFrameTime < 1 / 52) fastTime += 1;
          else fastTime = 0;
          if (fastTime >= 10 && pixelRatio < maxPixelRatio) {
            pixelRatio = Math.min(maxPixelRatio, pixelRatio + 0.05);
            renderer.setPixelRatio(pixelRatio);
            renderer.setSize(container.clientWidth, container.clientHeight, false);
            fastTime = 0;
          }
        }
      }
      gamepadControls.update(dt);
      controllerManager.update(dt, elapsed, cameraSystem.initialized ? cameraSystem.currentPos : null);
      cameraSystem.update(dt, elapsed);
      lightingSystem.update(cameraSystem.camera.position);
      treeField.update(cameraSystem.camera.position);
      cityLife.update(dt, cameraSystem.camera);
      audioSystem.update(dt, elapsed, cameraSystem.camera, lightingSystem.activePresetId === 'midnight');
      const player = controllerManager.getActiveEntity();
      if (locationTimer >= 0.65) {
        locationTimer = 0;
        const street = nearestStreetLabel(player.position.x, player.position.z);
        if (el('hud-location')) el('hud-location').textContent = street;
        if (!fullMap?.classList.contains('hidden') && el('fullmap-player-info')) el('fullmap-player-info').textContent = street;
      }
      if (speedElement) speedElement.textContent = `${Math.round(Math.abs(player.speed) * 2.23694)}`;
      if (altitudeElement) altitudeElement.textContent = player.type === 'helicopter' ? `${Math.round(player.position.y * 3.28084)}` : '—';
      if (cameraSystem.jakartaScenic) {
        const shot = cameraSystem.jakartaScenic;
        const sway = Math.sin(elapsed * 0.22) * 4;
        cameraSystem.camera.position.set(shot.pos.x + sway, shot.height || 38, shot.pos.z);
        cameraSystem.camera.lookAt(shot.look.x, 20, shot.look.z);
      }
      if (mapDrawTimer >= 0.2) {
        mapDrawTimer = 0;
        drawStreetMap(miniMapCanvas, { x: player.position.x, z: player.position.z }, 0.085, player.position);
        if (!fullMap?.classList.contains('hidden')) drawFullMap();
      }
      const fps = el('hud-fps');
      if (fps && fpsUpdateTimer >= 0.5) {
        fps.textContent = `${Math.round(1 / smoothFrameTime)}`;
        fpsUpdateTimer = 0;
      }
      const speedMeter = el('hud-speed-meter');
      if (speedMeter) speedMeter.style.transform = `scaleX(${Math.min(1, Math.abs(player.speed) / 35.76)})`;
      renderer.render(scene, cameraSystem.camera);
    });
    window.addEventListener('resize', () => {
      cameraSystem.onResize(container.clientWidth, container.clientHeight);
      renderer.setSize(container.clientWidth, container.clientHeight);
      if (!fullMap?.classList.contains('hidden')) fitFullMap();
    });
    selectMode('car');
  } catch (error) {
    console.error(error);
    report(`Gagal memuat permainan: ${error.message}`, 100);
    el('loading-overlay').classList.add('error');
  }
}

start();
