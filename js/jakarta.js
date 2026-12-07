import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { REAL_BUILDINGS } from './building-geodata.js';
import { REAL_TREES } from './tree-geodata.js';
import { ROADS, PARKS } from './jakarta-geodata.js';

const ORIGIN = { lat: -6.2, lon: 106.83 };
const el = (id) => document.getElementById(id);
const container = el('canvas-container');
const status = el('loading-status');
const progress = el('loading-progress');
const report = (message, amount) => {
  if (status) status.textContent = message;
  if (progress) progress.style.width = `${amount}%`;
};

function geo(lat, lon) {
  const a = 6378137, e2 = 6.69437999014e-3, phi = ORIGIN.lat * Math.PI / 180;
  const kx = Math.PI / 180 * a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2) * Math.cos(phi);
  const ky = Math.PI / 180 * a * (1 - e2) / (1 - e2 * Math.sin(phi) ** 2) ** 1.5;
  return { x: (lon - ORIGIN.lon) * kx, z: -(lat - ORIGIN.lat) * ky };
}

function addFootprint(geometry, building) {
  const polygon = building.polygons[0];
  if (!polygon?.outer || polygon.outer.length < 3) return;
  const shape = new THREE.Shape();
  polygon.outer.forEach((p, i) => i ? shape.lineTo(p.x, -p.z) : shape.moveTo(p.x, -p.z));
  shape.closePath();
  for (const hole of polygon.holes || []) {
    if (hole.length < 3) continue;
    const path = new THREE.Path();
    hole.forEach((p, i) => i ? path.lineTo(p.x, -p.z) : path.moveTo(p.x, -p.z));
    path.closePath();
    shape.holes.push(path);
  }
  const mesh = new THREE.ExtrudeGeometry(shape, { depth: Math.max(3, building.height), bevelEnabled: false, curveSegments: 1 });
  mesh.rotateX(-Math.PI / 2);
  geometry.push(mesh);
}

function addRoads(group) {
  const verts = [], indices = [];
  const widths = { motorway: 23, trunk: 19, primary: 16, secondary: 13, tertiary: 10, residential: 7, unclassified: 7, living_street: 5, service: 4 };
  for (const road of ROADS) {
    const width = widths[road.type] || 7;
    const pts = road.points;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ox = -dz / len * width / 2, oz = dx / len * width / 2, n = verts.length / 3;
      verts.push(a[0] + ox, 0.025, a[1] + oz, a[0] - ox, 0.025, a[1] - oz,
        b[0] + ox, 0.025, b[1] + oz, b[0] - ox, 0.025, b[1] - oz);
      indices.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  group.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x343b40, roughness: 0.98, side: THREE.DoubleSide })));
}

function addParks(group) {
  const material = new THREE.MeshStandardMaterial({ color: 0x526f55, roughness: 1, side: THREE.DoubleSide });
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

function addMonas(group) {
  const p = geo(-6.1754, 106.8272);
  const stone = new THREE.MeshStandardMaterial({ color: 0xc8c2ac, roughness: 0.82 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd99d25, metalness: 0.58, roughness: 0.35 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(24, 28, 9, 12), stone);
  base.position.set(p.x, 4.5, p.z); group.add(base);
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(7, 13, 104, 12), stone);
  tower.position.set(p.x, 61, p.z); group.add(tower);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(9, 19, 10), gold);
  flame.position.set(p.x, 123, p.z); group.add(flame);
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(78, 1.8, 78), new THREE.MeshStandardMaterial({ color: 0x9b978a }));
  plinth.position.set(p.x, 0.9, p.z); group.add(plinth);
  const hi = geo(-6.1951, 106.8231);
  const pool = new THREE.Mesh(new THREE.CylinderGeometry(35, 35, 0.65, 48), new THREE.MeshStandardMaterial({ color: 0x4b8d99, metalness: 0.24, roughness: 0.26 }));
  pool.position.set(hi.x, 0.38, hi.z); group.add(pool);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(39, 1.2, 8, 64), stone);
  ring.rotation.x = Math.PI / 2; ring.position.set(hi.x, 0.8, hi.z); group.add(ring);
  return { monas: p, bundaran: hi };
}

async function start() {
  try {
    report('Menyiapkan renderer 3D…', 8);
    const renderer = new THREE.WebGPURenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setClearColor(0xbcc5c5, 1);
    await renderer.init();
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbcc5c5);
    scene.fog = new THREE.Fog(0xbcc5c5, 1700, 5300);
    scene.add(new THREE.HemisphereLight(0xeaf3f2, 0x69645a, 2.15));
    const sun = new THREE.DirectionalLight(0xffedcf, 3.1);
    sun.position.set(-800, 1500, -900); scene.add(sun);

    const camera = new THREE.PerspectiveCamera(42, container.clientWidth / container.clientHeight, 0.5, 7000);
    camera.position.set(920, 760, 1120);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 30, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 90;
    controls.maxDistance = 3600;

    report('Membangun jalan dan ruang hijau Jakarta…', 20);
    const city = new THREE.Group(); city.name = 'Jakarta'; scene.add(city);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4300, 4300), new THREE.MeshStandardMaterial({ color: 0xa8aa9b, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.12; city.add(ground);
    addRoads(city);
    addParks(city);
    const landmarks = addMonas(city);

    report(`Menyusun ${REAL_BUILDINGS.length.toLocaleString('id-ID')} bangunan…`, 42);
    const batches = Array.from({ length: 6 }, () => []);
    for (let i = 0; i < REAL_BUILDINGS.length; i++) {
      const b = REAL_BUILDINGS[i];
      addFootprint(batches[i % batches.length], b);
    }
    const palette = [0xc8c5bd, 0xbcbeb9, 0xd1cbbf, 0xb5bfbd, 0xd6d0c4, 0xaeb5b6];
    for (let i = 0; i < batches.length; i++) {
      if (!batches[i].length) continue;
      const merged = mergeGeometries(batches[i], false);
      for (const g of batches[i]) g.dispose();
      if (!merged) continue;
      merged.computeVertexNormals();
      city.add(new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ color: palette[i], roughness: 0.88, metalness: 0.03 })));
    }

    report('Menambahkan pepohonan dan penanda kawasan…', 84);
    const treeGeo = new THREE.ConeGeometry(2.3, 8, 5);
    const treeMat = new THREE.MeshStandardMaterial({ color: 0x435f49, roughness: 1 });
    const trees = new THREE.InstancedMesh(treeGeo, treeMat, REAL_TREES.length / 2);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < REAL_TREES.length; i += 2) {
      dummy.position.set(REAL_TREES[i], 4, REAL_TREES[i + 1]);
      dummy.scale.setScalar(0.75 + ((i * 13) % 7) * 0.09);
      dummy.updateMatrix(); trees.setMatrixAt(i / 2, dummy.matrix);
    }
    city.add(trees);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    renderer.domElement.addEventListener('pointerdown', (event) => {
      const r = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - r.left) / r.width * 2 - 1, -((event.clientY - r.top) / r.height * 2 - 1));
      raycaster.setFromCamera(pointer, camera);
      const point = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(floor, point)) controls.target.set(point.x, Math.max(0, point.y), point.z);
    });
    el('view-monas').addEventListener('click', () => focus(landmarks.monas));
    el('view-hi').addEventListener('click', () => focus(landmarks.bundaran));
    el('view-all').addEventListener('click', () => {
      controls.target.set(0, 20, 0); camera.position.set(920, 760, 1120); controls.update();
    });
    function focus(p) { controls.target.set(p.x, 25, p.z); camera.position.set(p.x + 310, 240, p.z + 380); controls.update(); }

    const resize = () => {
      camera.aspect = container.clientWidth / container.clientHeight;
      camera.updateProjectionMatrix(); renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', resize);
    report('Siap dijelajahi', 100);
    el('loading-overlay').classList.add('done');
    el('building-count').textContent = REAL_BUILDINGS.length.toLocaleString('id-ID');
    el('road-count').textContent = ROADS.length.toLocaleString('id-ID');
    el('tree-count').textContent = Math.round(REAL_TREES.length / 2).toLocaleString('id-ID');
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); clock.getDelta(); });
  } catch (error) {
    console.error(error);
    report(`Gagal memuat kota: ${error.message}`, 100);
    el('loading-overlay').classList.add('error');
  }
}

start();
