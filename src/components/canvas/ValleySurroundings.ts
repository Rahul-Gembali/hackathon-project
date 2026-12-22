import * as THREE from 'three';
import { GRID_COLS, GRID_ROWS } from '../../config/constants';

const halfWidth = GRID_COLS / 2;
const halfDepth = GRID_ROWS / 2;
const { smoothstep, lerp } = THREE.MathUtils;

interface Shoreline {
  eastWest: boolean;
  coastal: boolean;
  left: (along: number) => number;
  right: (along: number) => number;
}

function hash(x: number, z: number) {
  const value = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

// Continuous value noise keeps the ridge silhouettes stable across scenario edits.
function noise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z);
  const u = smoothstep(x - i, 0, 1), v = smoothstep(z - j, 0, 1);
  return lerp(lerp(hash(i, j), hash(i + 1, j), u),
    lerp(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}

function distanceFromCity(x: number, z: number) {
  return Math.hypot(Math.max(0, Math.abs(x) - halfWidth), Math.max(0, Math.abs(z) - halfDepth));
}

function makeHeightField(basin: Shoreline) {
  const limit = basin.eastWest ? halfWidth : halfDepth;
  const ends = [-limit, limit].map(u => ({ left: basin.left(u), right: basin.right(u) }));
  return (x: number, z: number) => {
    const along = basin.eastWest ? x : z;
    const across = basin.eastWest ? z : x;
    const end = ends[along < 0 ? 0 : 1];
    const run = Math.max(0, Math.abs(along) - limit);
    const bend = (Math.sin(run * 0.31) * 2.4 + Math.sin(run * 0.13) * 5) * smoothstep(run, 0, 9);
    const bank = Math.max(end.left + bend - across, basin.coastal ? -Infinity : across - end.right - bend);
    const channel = Math.abs(along) >= limit || (basin.coastal && x >= halfWidth) ? bank : 20;
    if (channel <= 0) return -0.18 + Math.max(-1, channel * 1.7);

    const edge = distanceFromCity(x, z);
    const foothills = noise(x * 0.16, z * 0.16);
    const ridge = 1 - Math.abs(2 * noise(x * 0.077 + 3.4, z * 0.073) - 1);
    const detail = noise(x * 0.48, z * 0.48) + 0.35 * noise(x * 1.25, z * 1.25);
    const highland = smoothstep(edge, 3, 16);
    const elevation = smoothstep(edge, 0, 5) * (0.4 + 2.6 * foothills + 0.48 * detail)
      + highland * (1.6 + 7.4 * ridge ** 2 + 2.1 * detail + 2 * foothills);
    return -0.18 + 0.17 * smoothstep(channel, 0, 0.35) + elevation * smoothstep(channel, 0, 7);
  };
}

type HeightField = ReturnType<typeof makeHeightField>;

// Sample finely near the editable grid, then progressively coarsen the distant ridges.
function coordinates(extent: number) {
  const axis = [0];
  for (let i = 1; i <= extent * 3; i++) axis.push(i / 3);
  for (let i = 1; i <= 60; i++) axis.push(extent + i / 3);
  for (let i = 1; i <= 26; i++) axis.push(extent + 20 + i * (0.6 + i * 0.11));
  return [...axis.slice(1).reverse().map(v => -v), ...axis];
}

function buildHills(height: HeightField) {
  const xs = coordinates(halfWidth), zs = coordinates(halfDepth);
  const xyz: number[] = [], triangles: number[] = [], colors: number[] = [];
  const meadow = new THREE.Color('#A8B86C'), spruce = new THREE.Color('#466E52');
  const stone = new THREE.Color('#858681'), snow = new THREE.Color('#F6F7F0');
  const grass = new THREE.Color('#BFC78A'), beach = new THREE.Color('#D3C6A3');
  const color = new THREE.Color();
  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i], z = zs[j], y = height(x, z);
      const edge = distanceFromCity(x, z);
      xyz.push(x, y, z);
      const patches = noise(0.31 * x, 0.31 * z);
      const slope = Math.hypot(y - height(x + 0.35, z), y - height(x, z + 0.35));
      color.copy(meadow).lerp(spruce, smoothstep(patches + y * 0.05, 0.25, 0.97))
        .lerp(grass, 1 - smoothstep(edge, 0, 2.5))
        .lerp(stone, smoothstep(slope + y * 0.065, 0.48, 0.95))
        .lerp(snow, smoothstep(y + patches * 2 - slope * 1.4, 8.9, 11.5))
        .lerp(beach, 1 - smoothstep(y, -0.15, 0.02))
        .multiplyScalar(0.9 + hash(i, j) * 0.17);
      colors.push(color.r, color.g, color.b);
      if (!i || !j) continue;
      if (xs[i - 1] >= -halfWidth && x <= halfWidth && zs[j - 1] >= -halfDepth && z <= halfDepth) continue;
      const b = j * xs.length + i, a = b - xs.length;
      triangles.push(a - 1, b - 1, b, b, a, a - 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  mesh.receiveShadow = true;
  return mesh;
}

function trailOffset(x: number, z: number) {
  return 1.82 + 0.53 * Math.sin(0.55 * (x + z)) + 0.29 * Math.sin(0.85 * (x - z));
}

// A walking trail skirts the raised city lots and breaks at each riverbank.
function buildTrails(group: THREE.Group, height: HeightField) {
  const positions: number[] = [], indices: number[] = [];
  const points: THREE.Vector2[] = [];
  const segments = 880;
  for (let i = 0; i <= segments; i++) {
    const angle = i * Math.PI * 2 / segments;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    const radius = Math.min(halfWidth / Math.abs(dx), halfDepth / Math.abs(dz));
    const x = radius * dx, z = radius * dz;
    const margin = trailOffset(x, z);
    // Use a rounded extension of the rectangular boundary around the corners.
    let low = radius, high = radius + margin * 2.2;
    for (let j = 0; j < 9; j++) {
      const mid = (low + high) / 2;
      if (distanceFromCity(mid * dx, mid * dz) < margin) low = mid;
      else high = mid;
    }
    points.push(new THREE.Vector2(high * dx, high * dz));
  }
  let previousOnLand = false;
  points.forEach((point, i) => {
    const next = points[(i + 1) % segments];
    const previous = points[(i + segments - 1) % segments];
    const direction = next.clone().sub(previous).normalize();
    const onLand = height(point.x, point.y) > -0.03;
    for (const offset of [-0.12, 0.12]) {
      const x = point.x + direction.y * offset, z = point.y - direction.x * offset;
      positions.push(x, height(x, z) + 0.046, z);
    }
    if (previousOnLand && onLand) {
      const v = i * 2;
      indices.push(v - 2, v, v - 1, v, v + 1, v - 1);
    }
    previousOnLand = onLand;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const trail = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#DCC495', side: THREE.DoubleSide }));
  trail.receiveShadow = true;
  group.add(trail);
}

function buildForest(height: HeightField) {
  const trees: THREE.Matrix4[] = [];
  const colors: THREE.Color[] = [];
  const needles = new THREE.Color('#19483C'), tips = new THREE.Color('#759852');
  const pose = new THREE.Object3D();
  for (let i = 0; i < 15500; i++) {
    const x = (hash(i, 7) - 0.5) * 84, z = (hash(i, 9) - 0.5) * 72;
    const edge = distanceFromCity(x, z);
    if (edge < 0.42 || edge > 22 || Math.abs(edge - trailOffset(x, z)) < 0.44) continue;
    const y = height(x, z);
    if (y < -0.02 || y > 6.1 || noise(x * 0.26, z * 0.26) < 0.39 + hash(i, 5) * 0.22) continue;
    const h = 0.42 + hash(i, 12) * 1.27;
    const color = needles.clone().lerp(tips, hash(i, 3) * 0.77);
    pose.rotation.y = i * 0.7;
    for (const tier of [0, 1]) {
      const w = h * (tier ? 0.42 : 0.58);
      pose.position.set(x, y + h * (tier ? 0.66 : 0.27), z);
      pose.scale.set(w, h * (tier ? 0.72 : 0.92), w);
      pose.updateMatrix();
      trees.push(pose.matrix.clone());
      colors.push(color.clone().multiplyScalar(tier ? 1.22 : 0.86));
    }
  }
  const forest = new THREE.InstancedMesh(new THREE.ConeGeometry(0.5, 1, 6),
    new THREE.MeshStandardMaterial({ flatShading: true }), trees.length);
  trees.forEach((matrix, index) => {
    forest.setMatrixAt(index, matrix);
    forest.setColorAt(index, colors[index]);
  });
  forest.castShadow = forest.receiveShadow = true;
  return forest;
}

export function buildSurroundings(group: THREE.Group, basin: Shoreline, ripples: THREE.Texture) {
  const height = makeHeightField(basin);
  group.add(buildHills(height), buildForest(height));

  // The surrounding water meets the simulation's river at the same level and UV scale.
  const water = new THREE.MeshStandardMaterial({
    color: '#7FB8CA', map: ripples, bumpMap: ripples, bumpScale: 0.32, roughness: 0.32,
    emissive: '#367B8C', emissiveIntensity: 0.33,
  });
  for (const [x, z, w, d] of [[0, -62, 236, 100], [0, 62, 236, 100], [-68, 0, 100, 24], [68, 0, 100, 24]]) {
    const plane = new THREE.PlaneGeometry(w, d);
    plane.rotateX(-Math.PI / 2);
    plane.translate(x, -0.17, z);
    const { position, uv } = plane.attributes;
    for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / 4, -position.getZ(i) / 4);
    group.add(new THREE.Mesh(plane, water));
  }
  buildTrails(group, height);
  return height;
}
