import * as THREE from 'three';

type Point = [number, number];
type Height = (x: number, z: number) => number;
type Sample = { x: number; z: number; y: number; nx: number; nz: number; bridge: boolean };
type Lot = {
  x: number; y: number; z: number; yaw: number; variant: number;
  driveLength: number; driveRise: number;
};
type VehiclePart = { transform: THREE.Matrix4; color: THREE.Color };

// One shared occupancy grid keeps roadside trees and buildings clear of the pavement.
function makeClearanceMap() {
  const cells = new Set<number>();
  const key = (i: number, j: number) => i * 4096 + j;
  return {
    reserve(x: number, z: number, radius: number) {
      const r = radius * 4;
      for (let i = Math.floor(x * 4 - r); i <= x * 4 + r; i++) {
        for (let j = Math.floor(z * 4 - r); j <= z * 4 + r; j++) {
          if ((i - x * 4) ** 2 + (j - z * 4) ** 2 <= r * r) cells.add(key(i, j));
        }
      }
    },
    occupied: (x: number, z: number) => cells.has(key(Math.round(x * 4), Math.round(z * 4))),
  };
}

function laneMaterial(local: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = local ? '#CABEA5' : '#BAB6A5';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = local ? '#898986' : '#535D65';
  ctx.fillRect(9, 0, 110, 128);
  ctx.fillStyle = '#FFF8DF';
  if (!local) {
    ctx.fillRect(14, 0, 3, 128);
    ctx.fillRect(111, 0, 3, 128);
    ctx.fillStyle = '#FFDA85';
  }
  ctx.fillRect(62, 0, 4, 68);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  return new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: 0.95 });
}

function pavement(group: THREE.Group, material: THREE.Material) {
  const xyz: number[] = [], uv: number[] = [], indices: number[] = [];
  return {
    append(path: Sample[], width: number, repeats: number) {
      path.forEach(({ x, z, y, nx, nz }, i) => {
        const v = xyz.length / 3;
        for (const side of [-1, 1]) {
          const offset = side * width * 0.5;
          xyz.push(x + nx * offset, y, z + nz * offset);
          uv.push((side + 1) / 2, repeats * i / (path.length - 1));
        }
        if (i) indices.push(v - 2, v - 1, v, v, v - 1, v + 1);
      });
    },
    mount() {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const road = new THREE.Mesh(geometry, material);
      road.receiveShadow = true;
      group.add(road);
    },
  };
}

// Both lanes follow the same arc-length samples as the road, including on bridges.
// Bake the vehicle parts once, then move them in a single instanced draw call.
function traffic(group: THREE.Group, path: Sample[], length: number) {
  const cars: { parts: VehiclePart[]; side: number; start: number }[] = [];
  const pose = new THREE.Object3D();
  const vehicle = new THREE.Object3D();
  const matrix = new THREE.Matrix4();
  const colors = ['#C44E32', '#FFF8EB', '#226680', '#ECA62D', '#394558', '#8DACA3', '#F4ECDD'];
  const count = Math.floor(length / 5.6);
  let total = 0;
  for (const side of [-1, 1]) for (let i = 0; i < count; i++) {
    const id = i * 2 + (side > 0 ? 1 : 0);
    const paint = colors[id % colors.length];
    const truck = id % 5 === 1, bus = id % 9 === 4;
    const size = truck ? 0.76 : bus ? 0.69 : 0.45;
    const parts: VehiclePart[] = [];
    function box(color: string, x: number, y: number, w: number, h: number, d: number) {
      pose.position.set(x, y, 0);
      pose.scale.set(w, h, d);
      pose.updateMatrix();
      parts.push({ transform: pose.matrix.clone(), color: new THREE.Color(color) });
    }
    for (const axle of [-1, 1]) box('#283137', axle * size * 0.31, 0.047, 0.087, 0.094, 0.227);
    box(paint, 0, 0.108, size, 0.124, 0.22);
    if (truck) {
      box('#E9E5D6', -0.116, 0.224, 0.51, 0.25, 0.245);
      box('#293C46', 0.276, 0.2, 0.2, 0.1, 0.213);
      box(paint, 0.272, 0.264, 0.195, 0.038, 0.22);
    } else {
      box('#253C47', -0.01, 0.205, bus ? 0.67 : 0.29, bus ? 0.12 : 0.085, 0.203);
      box(paint, -0.012, bus ? 0.28 : 0.25, bus ? 0.66 : 0.2, 0.032, 0.196);
    }
    box('#FFF7CF', size / 2, 0.115, 0.015, 0.033, 0.18);
    box('#A12C1F', -size / 2, 0.116, 0.016, 0.038, 0.175);
    cars.push({ parts, side, start: (i + 0.45 + 0.29 * Math.sin(id * 13.5)) / count });
    total += parts.length;
  }
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), total);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  let index = 0;
  for (const car of cars) for (const part of car.parts) mesh.setColorAt(index++, part.color);
  group.add(mesh);

  let distance = 0;
  return (dt: number) => {
    distance = (distance + dt * 1.55) % length;
    let slot = 0;
    for (const { parts, side, start } of cars) {
      const t = ((start + side * distance / length + 1) % 1) * (path.length - 1);
      const i = Math.floor(t), a = path[i], b = path[i + 1];
      const mix = (v: number, w: number) => THREE.MathUtils.lerp(v, w, t - i);
      const nx = mix(a.nx, b.nx), nz = mix(a.nz, b.nz);
      vehicle.position.set(mix(a.x, b.x) + nx * side * 0.24, mix(a.y, b.y), mix(a.z, b.z) + nz * side * 0.24);
      vehicle.rotation.set(0, Math.atan2(nx * side, nz * side),
        Math.atan2((b.y - a.y) * side, Math.hypot(b.x - a.x, b.z - a.z)), 'YXZ');
      vehicle.updateMatrix();
      for (const part of parts) mesh.setMatrixAt(slot++, matrix.multiplyMatrices(vehicle.matrix, part.transform));
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
}

export function buildRoads(group: THREE.Group, height: Height, cityHeight: Height, coastal: boolean) {
  const highway = pavement(group, laneMaterial(false));
  const streets = pavement(group, laneMaterial(true));
  const { reserve, occupied } = makeClearanceMap();
  const lots: Lot[] = [];
  const roads: { path: Sample[]; width: number }[] = [];
  const bridges: (Sample & { width: number })[] = [];
  const approaches: Sample[] = [];

  function road(points: Point[], width: number, closed = false, fromTown = false) {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z)), closed);
    curve.arcLengthDivisions = points.length * 64;
    const length = curve.getLength();
    const count = Math.ceil(length * 7);
    const local = width < 0.8;
    const path = curve.getSpacedPoints(count).map(({ x, z }, i) => {
      const tangent = curve.getTangentAt(i / count);
      const nx = -tangent.z, nz = tangent.x;
      const ground = height(x, z);
      const w = width / 2;
      const top = Math.max(ground, height(x + nx * w, z + nz * w), height(x - nx * w, z - nz * w));
      // Keep the river open below a level bridge deck. Ramp to the town's raised lots.
      const deck = Math.max(0.062, top + 0.035) + (local ? 0 : width > 1 ? 0.05 : 0.022);
      const y = fromTown ? THREE.MathUtils.lerp(cityHeight(points[0][0] * 0.996, points[0][1] * 0.996) + 0.02,
        deck, THREE.MathUtils.smoothstep(i * length / count, 0, 1.45)) : deck;
      reserve(x, z, w + 0.63);
      const sample = { x, y, z, nx, nz, bridge: ground < -0.13 };
      if (sample.bridge) bridges.push({ ...sample, width });
      return sample;
    });
    (local ? streets : highway).append(path, width, Math.round(length / 0.83));
    roads.push({ path, width });
    return { path, length };
  }

  // The bayside route continues inland at both ends instead of circling over open sea.
  const west: Point[] = [[6, 15.1], [-2, 14.25], [-10, 16.6], [-15.8, 15.55], [-20.2, 11.1],
    [-22.7, 5], [-20.4, -3.1], [-21.1, -8.6], [-17.2, -14.4], [-10.7, -17.4], [-4, -15.4], [4.5, -14.8]];
  const east: Point[] = [[11, -17.1], [17, -15.6], [21.9, -9], [20.5, -2], [21.7, 5.6],
    [19.3, 11.9], [13.5, 16.55]];
  const trunk = road(coastal
    ? [[-13, 100], [-1, 52], [4, 31], [7.3, 21], ...west, [7, -20], [3, -31], [5, -52], [-15, -100]]
    : [...west, ...east], 1.13, !coastal);
  const updateTraffic = traffic(group, trunk.path, trunk.length);
  updateTraffic(0);

  const exits: Point[][] = [
    [west[4], [-25, 13], [-30, 19], [-41, 22], [-55, 34]],
    [west[8], [-22, -17], [-27, -23], [-38, -24], [-54, -31]],
    [west[9], [-12, -22], [-18, -29], [-22, -46]],
    [west[2], [-12, 23], [-10, 28], [-17, 44]],
  ];
  if (!coastal) exits.push(
    [east[0], [14, -22], [24, -26], [31, -38]],
    [east[2], [27, -11], [34, -18], [49, -19]],
    [east[5], [23, 16], [32, 18], [47, 29]],
  );
  for (const exit of exits) {
    // Continue the outbound bearing to the horizon, even in the wide camera view.
    const [x, z] = exit[exit.length - 1];
    const [px, pz] = exit[exit.length - 2];
    const reach = Math.min((100 - Math.abs(x)) / Math.abs(x - px), (100 - Math.abs(z)) / Math.abs(z - pz));
    road([...exit, [x + (x - px) * reach, z + (z - pz) * reach]], 0.92);
  }

  const links: Point[][] = [
    [[-18, -8], [-19.3, -8], west[7]], [[-18, 4], [-19.4, 4], [-21, 4.8], west[5]],
    [[-18, 8], [-19.2, 8.3], west[4]], [[-18, 0], [-19.3, -0.4], west[6]],
    [[6, -12], [6, -13.25], west[11]],
    [[-12, -12], [-12, -13.3], [-10.9, -15.2], west[9]], [[-6, -12], [-6, -13.2], west[10]],
    [[-12, 12], [-12, 13.3], [-14, 14.5], west[3]], [[6, 12], [6, 13.3], west[0]],
  ];
  if (!coastal) links.push(
    [[12, -12], [12, -13.1], [11, -15.4], east[0]], [[18, -8], [19.4, -8], east[2]],
    [[18, 8], [19.3, 8.25], [19.9, 9.4], east[5]], [[18, -4], [19.4, -3.8], east[3]],
    [[18, 4], [19.1, 4], east[4]], [[12, 12], [12, 13.2], [13.2, 14.9], east[6]],
  );
  for (const link of links) {
    if (link.some(([x, z]) => height(x, z) < -0.03)) continue;
    const { path } = road(link, 0.65, false, true);
    approaches.push(path[Math.floor(path.length * 0.42)]);
  }

  // Secondary roads climb only the lower slopes, wrapping the corner neighborhoods.
  const lanes: Point[][] = [
    [west[7], [-24.2, -9.8], [-24.6, -14], [-22, -17]],
    [west[3], [-17, 18.2], [-21.5, 18.3], [-25, 13]],
    [west[5], [-26, 3.6], [-27.2, -1], [-25.4, -4.6], west[6]],
  ];
  if (!coastal) lanes.push(
    [east[1], [19, -19.4], [23, -18.1], [25, -14.6], [27, -11]],
    [east[4], [25, 6.2], [27, 10], [23, 16]],
    [east[6], [15.7, 20], [20.4, 20.2], [23, 16]],
  );
  for (const lane of lanes) if (lane.every(([x, z]) => height(x, z) > -0.03)) road(lane, 0.6);

  // Stagger the houses and turn each front door toward its own street.
  for (const { path, width } of roads) {
    for (let i = 6; i < path.length - 4; i += 13) {
      const { x, z, nx, nz, bridge } = path[i];
      if (bridge) continue;
      for (const side of [-1, 1]) {
        const variant = Math.abs(Math.round(173 * x + 97 * z + side * 19));
        if (variant % 5 === 0) continue;
        const offset = side * (1.44 + 0.09 * (variant % 4));
        const px = x + nx * offset, pz = z + nz * offset;
        const edge = Math.hypot(Math.max(0, Math.abs(px) - 18), Math.max(0, Math.abs(pz) - 12));
        if (edge < 0.85 || edge > 9.6 || occupied(px, pz)) continue;
        const levels = [height(px, pz), height(px + 0.55, pz), height(px - 0.55, pz),
          height(px, pz + 0.55), height(px, pz - 0.55)];
        const top = Math.max(...levels), bottom = Math.min(...levels);
        if (bottom < -0.025 || top > 1.95 || top - bottom > 0.48) continue;
        const y = top + 0.035;
        lots.push({ x: px, y, z: pz, yaw: Math.atan2(-nx * side, -nz * side), variant,
          driveLength: Math.abs(offset) - width / 2 - 0.48, driveRise: path[i].y - y });
        reserve(px, pz, 1.47);
      }
    }
  }
  highway.mount();
  streets.mount();
  return { lots, bridges, approaches, occupied, updateTraffic };
}
