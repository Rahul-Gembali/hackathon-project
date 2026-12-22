import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { ArrowLeft } from 'lucide-react';
import { buildSurroundings } from './ValleySurroundings';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import {
  CELL_SIZE_M,
  GRID_COLS,
  GRID_ROWS,
  MIN_SEPARATION_M,
  PALETTE,
} from '../../config/constants';
import { findPracticeStop, PRACTICE_STOPS, type PracticeStop } from '../../data/practiceStops';
import { getDronePositionAtTime } from '../../engine/deconfliction';
import { formatClockMMSS, formatSignedDelta } from '../../state/diff';
import {
  getActiveDiff,
  getActivePlan,
  getCompletedTaskIdsAtTime,
  getPriorPlanForActiveMode,
  missionStore,
  type MissionStoreState,
} from '../../state/missionStore';
import type {
  DroneId,
  DronePlan,
  DroneSpec,
  GridCoord,
  MissionTask,
  NoFlyZone,
  ScenarioPreset,
  SensorType,
} from '../../types/kestrel';

const GRID_HALF_X = (GRID_COLS - 1) / 2;
const GRID_HALF_Z = (GRID_ROWS - 1) / 2;
const ROUTE_ANIM_DURATION_MS = 650;
const ROUTE_ANIM_STAGGER_MS = 60;
const NFZ_HEIGHT = 4.9;


const DRONE_BASE_ALT: Record<DroneId, number> = {
  K01: 3.15,
  K02: 3.45,
  K03: 2.9,
  K04: 3.7,
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function gridToWorld(x: number, y: number, elev = 0): THREE.Vector3 {
  return new THREE.Vector3(x - GRID_HALF_X, elev, y - GRID_HALF_Z);
}

function worldToGridClamped(wx: number, wz: number): GridCoord {
  return {
    x: clamp(Math.round(wx + GRID_HALF_X), 0, GRID_COLS - 1),
    y: clamp(Math.round(wz + GRID_HALF_Z), 0, GRID_ROWS - 1),
  };
}

function pointInZone(pt: GridCoord, z: NoFlyZone): boolean {
  return (
    pt.x >= z.xMin - 0.5 &&
    pt.x <= z.xMax + 0.5 &&
    pt.y >= z.yMin - 0.5 &&
    pt.y <= z.yMax + 0.5
  );
}

function segmentCrossesActiveZone(a: GridCoord, b: GridCoord, zones: NoFlyZone[]): boolean {
  if (!zones.length) return false;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  for (const z of zones) {
    if (!z.active) continue;
    if (pointInZone(a, z) || pointInZone(b, z) || pointInZone(mid, z)) return true;
  }
  return false;
}

// Batch small architectural details by shape so a city block costs only a few draws.
class ModelParts {
  private batches = new Map<string, { geometry: THREE.BufferGeometry; transforms: THREE.Matrix4[]; colors: THREE.Color[] }>();
  private pose = new THREE.Object3D();
  private origin?: THREE.Matrix4;

  at(x: number, y: number, z: number, yaw: number, build: () => void) {
    this.origin = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
    build();
    this.origin = undefined;
  }

  add(kind: 'box' | 'round' | 'ball' | 'fir' | 'roof' | 'hip' | 'lamp', color: string,
      x: number, y: number, z: number, width: number, height: number, depth: number,
      pitch = 0, yaw = 0, roll = 0) {
    let batch = this.batches.get(kind);
    if (!batch) {
      let geometry: THREE.BufferGeometry;
      if (kind === 'round') geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
      else if (kind === 'ball' || kind === 'lamp') geometry = new THREE.IcosahedronGeometry(0.5, 1);
      else if (kind === 'fir') geometry = new THREE.ConeGeometry(0.5, 1, 7);
      else if (kind === 'roof' || kind === 'hip') {
        const roof = new THREE.BoxGeometry();
        const pos = roof.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          if (pos.getY(i) > 0) {
            pos.setZ(i, 0);
            if (kind === 'hip') pos.setX(i, pos.getX(i) * 0.52);
          }
        }
        roof.computeVertexNormals();
        geometry = roof;
      } else geometry = new THREE.BoxGeometry();
      batch = { geometry, transforms: [], colors: [] };
      this.batches.set(kind, batch);
    }
    this.pose.position.set(x, y, z);
    this.pose.scale.set(width, height, depth);
    this.pose.rotation.set(pitch, yaw, roll, 'YXZ');
    this.pose.updateMatrix();
    if (this.origin) this.pose.matrix.premultiply(this.origin);
    batch.transforms.push(this.pose.matrix.clone());
    batch.colors.push(new THREE.Color(color));
  }

  mount(parent: THREE.Object3D) {
    for (const [kind, batch] of this.batches) {
      const light = kind === 'lamp';
      const material = light ? new THREE.MeshBasicMaterial({ toneMapped: false })
        : new THREE.MeshStandardMaterial({ roughness: 0.77, flatShading: true });
      const mesh = new THREE.InstancedMesh(batch.geometry, material, batch.transforms.length);
      batch.transforms.forEach((matrix, index) => {
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, batch.colors[index]);
      });
      mesh.castShadow = mesh.receiveShadow = !light;
      parent.add(mesh);
    }
  }
}

function makeTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

function plaque(parent: THREE.Object3D, text: string, x: number, y: number, z: number, width: number) {
  const map = makeTexture(256, 96, (ctx) => {
    ctx.fillStyle = '#464B45';
    ctx.fillRect(0, 0, 256, 96);
    ctx.fillStyle = '#FFF7D9';
    ctx.font = 'bold 67px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(text, 128, 72);
  });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(width, width * 0.375),
    new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }));
  plate.position.set(x, y, z);
  parent.add(plate);
}

function buildFrame(group: THREE.Group) {
  const oak = makeTexture(1024, 128, (ctx) => {
    ctx.fillStyle = '#BB8961';
    ctx.fillRect(0, 0, 1024, 128);
    for (let i = 0; i < 110; i++) {
      ctx.strokeStyle = i % 4 ? '#683F241C' : '#FFF2C840';
      ctx.beginPath();
      for (let u = 0; u <= 1024; u += 4) ctx.lineTo(u, i * 1.2 + Math.sin(u * 0.022 + i * 0.1) * 2);
      ctx.stroke();
    }
  });
  const base = new THREE.Mesh(new RoundedBoxGeometry(37.1, 0.91, 25.1, 3, 0.14),
    new THREE.MeshStandardMaterial({ map: oak, roughness: 0.55 }));
  base.position.y = -1.29;
  base.castShadow = base.receiveShadow = true;
  group.add(base);
  const parts = new ModelParts();
  parts.add('box', '#433C33', 0, -1.76, 0, 36.65, 0.12, 24.65);
  parts.add('box', '#A27542', 0, -0.85, 0, 36.8, 0.06, 24.8);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    parts.add('box', '#D7AC66', sx * 17.6, -1.28, sz * 12.55, 1.94, 0.72, 0.06);
    parts.add('box', '#D7AC66', sx * 18.55, -1.28, sz * 11.6, 0.06, 0.72, 1.94);
    for (const dx of [16.9, 18.25]) {
      parts.add('round', '#765333', sx * dx, -1.28, sz * 12.59, 0.11, 0.04, 0.11, Math.PI / 2);
    }
  }
  for (let i = 0; i <= 10; i++) {
    parts.add('box', '#493829', i - 15.8, -1.25, 12.56, 0.042, i % 5 ? 0.16 : 0.38, 0.015);
  }
  parts.add('box', '#493829', -10.8, -1.15, 12.56, 10, 0.045, 0.015);
  plaque(group, '1 km', -4.8, -1.28, 12.57, 1.45);
  parts.mount(group);
}

function slab(parent: THREE.Group, outline: THREE.Vector2[], bottom: number, top: number,
    color: string, map?: THREE.Texture) {
  const bevel = 0.035;
  const shape = new THREE.Shape(outline.map(p => new THREE.Vector2(p.x, -p.y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: top - bottom - 2 * bevel, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / GRID_COLS + 0.5, 0.5 - position.getZ(i) / GRID_ROWS);
  }
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, map: map ?? null }));
  mesh.position.y = bottom + bevel;
  mesh.receiveShadow = mesh.castShadow = true;
  parent.add(mesh);
}

// Each scenario describes two ordered shorelines. Sample both on the same axis
// so banks, flooded shallows and bridge abutments meet precisely.
function buildBasin(group: THREE.Group, scenario: ScenarioPreset, ripples: THREE.Texture) {
  const eastWest = scenario.id === 'dambreach';
  const coastal = scenario.id === 'squall';
  const length = eastWest ? GRID_COLS : GRID_ROWS;
  const span = eastWest ? GRID_ROWS : GRID_COLS;
  const point = (along: number, across: number) => eastWest
    ? new THREE.Vector2(along, across) : new THREE.Vector2(across, along);
  const polygon = scenario.riverPolygon.map(p => point(p.x - GRID_HALF_X, p.y - GRID_HALF_Z));
  const near = coastal ? [polygon[0], ...polygon.slice(3).reverse()]
    : eastWest ? polygon.slice(0, 4) : [polygon[0], ...polygon.slice(5).reverse()];
  const far = coastal ? polygon.slice(1, 3)
    : eastWest ? polygon.slice(4).reverse() : polygon.slice(1, 5);
  function bank(points: THREE.Vector2[]) {
    points[0].x = -length / 2;
    points[points.length - 1].x = length / 2;
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p.x, p.y, 0)));
    const samples = curve.getPoints(96);
    return (along: number) => {
      const index = samples.findIndex(p => p.x >= along);
      if (index < 0) return samples[samples.length - 1].y;
      if (index === 0) return samples[0].y;
      const a = samples[index - 1], b = samples[index];
      return THREE.MathUtils.lerp(a.y, b.y, (along - a.x) / (b.x - a.x));
    };
  }
  const left = bank(near);
  const right = coastal ? () => span / 2 : bank(far);
  const paper = createTerrainTopTexture(scenario);
  const rows = Array.from({ length: 97 }, (_, i) => length * (i / 96 - 0.5));
  for (const side of coastal ? [-1] : [-1, 1]) {
    const shore = side < 0 ? left : right;
    const outline = rows.map(u => point(u, shore(u)));
    outline.push(point(length / 2, side * span / 2), point(-length / 2, side * span / 2));
    slab(group, outline, -0.84, 0, '#FFFFFF', paper);
  }

  const floor = new THREE.Mesh(new THREE.BoxGeometry(36, 0.16, 24),
    new THREE.MeshStandardMaterial({ color: '#498FA9' }));
  floor.position.y = -0.75;
  group.add(floor);
  const positions: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const deep = new THREE.Color('#7FB8CA'), shallow = new THREE.Color('#97CCDB');
  const foam = new THREE.Color('#EDFFF4');
  // Additional edge columns concentrate light in the thin flooded margins.
  const fractions = [0, 0.024, 0.09, 0.26, 0.5, 0.74, 0.91, 0.976, 1];
  rows.forEach((u, i) => {
    fractions.forEach((v, j) => {
      const p = point(u, THREE.MathUtils.lerp(left(u), right(u), v));
      const depth = Math.min(v, coastal ? 1 : 1 - v);
      const color = shallow.clone().lerp(deep, Math.min(1, depth * 4))
        .lerp(foam, Math.max(0, 1 - depth * 22));
      positions.push(p.x, -0.17, p.y);
      colors.push(color.r, color.g, color.b);
      uvs.push(p.x / 4, -p.y / 4);
      if (i && j) {
        const b = positions.length / 3 - 1, a = b - fractions.length;
        if (eastWest) indices.push(a - 1, a, b, b, b - 1, a - 1);
        else indices.push(a - 1, b - 1, b, b, a, a - 1);
      }
    });
  });
  const surface = new THREE.BufferGeometry();
  surface.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  surface.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  surface.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  const water = new THREE.Mesh(surface, new THREE.MeshPhysicalMaterial({
    vertexColors: true, map: ripples, bumpMap: ripples, bumpScale: 0.32, roughness: 0.32,
    emissive: '#367B8C', emissiveIntensity: 0.33, transparent: true, opacity: 0.86,
    side: THREE.DoubleSide, depthWrite: false, thickness: 0.5, attenuationColor: deep, attenuationDistance: 1.3,
  }));
  water.receiveShadow = true;
  group.add(water);
  for (const u of [-length / 2, length / 2]) {
    const p = point(u, (left(u) + right(u)) / 2);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(right(u) - left(u), 0.5),
      new THREE.MeshPhysicalMaterial({ color: deep, side: THREE.DoubleSide, roughness: 0.25 }));
    face.rotation.y = eastWest ? Math.PI / 2 : 0;
    face.position.set(p.x, -0.42, p.y);
    group.add(face);
  }
  if (coastal) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.5),
      new THREE.MeshPhysicalMaterial({ color: deep, roughness: 0.25 }));
    face.rotation.y = Math.PI / 2;
    face.position.set(span / 2, -0.42, 0);
    group.add(face);
  }
  return { left, right, point, eastWest, coastal, paper };
}

function buildTerraces(group: THREE.Group, parts: ModelParts, scenario: ScenarioPreset, paper: THREE.Texture) {
  const levels: { outline: THREE.Vector2[]; height: number }[] = [];
  scenario.contourPolylines.forEach((line, index) => {
    const points = line.map(p => gridToWorld(p.x, p.y));
    const first = points[0], last = points[points.length - 1];
    const edgeX = Math.sign(first.x) * 17.96;
    const edgeZ = Math.sign(first.z) * 11.96;
    const outline = new THREE.CatmullRomCurve3(points).getPoints(36).map(p => new THREE.Vector2(p.x, p.z));
    if (scenario.id === 'squall') {
      outline.push(new THREE.Vector2(-17.96, last.z), new THREE.Vector2(-17.96, first.z));
    } else {
      const north = last.z < 0;
      const z = north ? -11.96 : 11.96;
      if (scenario.id === 'highwater' && index === 1) outline.push(new THREE.Vector2(last.x, -11.96));
      outline.push(new THREE.Vector2(edgeX, z));
      if (scenario.id === 'dambreach' && index === 1) {
        outline.push(new THREE.Vector2(first.x, edgeZ));
      }
    }
    const height = scenario.id === 'squall' ? (3 - index) * 0.15
      : scenario.id === 'highwater' && index === 0 ? 0.42 : 0.2;
    slab(group, outline, -0.02, height, ['#FFFFFF', '#FAF7EA', '#F3EEDD'][index], paper);
    levels.push({ outline, height });
    const post = points[1];
    parts.add('round', '#805A34', post.x, height + 0.37, post.z, 0.065, 0.74, 0.065);
    plaque(group, (18 + index * 8) + 'm', post.x, height + 0.72, post.z + 0.04, 1.05);
  });
  return (x: number, z: number) => {
    let y = 0;
    for (const { outline, height } of levels) {
      let inside = false;
      let prev = outline[outline.length - 1];
      for (const curr of outline) {
        if ((curr.y > z) !== (prev.y > z) && x < (prev.x - curr.x) * (z - curr.y) / (prev.y - curr.y) + curr.x) {
          inside = !inside;
        }
        prev = curr;
      }
      if (inside) y = Math.max(y, height);
    }
    return y;
  };
}

function house(parts: ModelParts, x: number, y: number, z: number, variant: number, scale = 1) {
  const roof = ['#AE4836', '#873F32', '#425569', '#C0613F', '#466B68'][variant % 5];
  const walls = ['#F6E9CF', '#E7C9A8', '#FFFAEC', '#DAC8B2'][variant % 4];
  const trim = variant % 3 ? '#5F4533' : '#2B554F';
  const floors = variant % 3 === 0 ? 2 : 1;
  const h = (0.13 + floors * 0.34) * scale;
  const w = 0.9 * scale, d = 0.65 * scale;
  const eaves = y + h, front = z + d * 0.5;
  parts.add('box', '#A69E88', x, y + 0.04, z, w + 0.05, 0.1, d + 0.05);
  parts.add('box', walls, x, y + h / 2, z, w, h, d);
  parts.add('box', trim, x, eaves, z, w * 1.13, 0.05, d * 1.22);
  const hip = variant % 2 === 0;
  parts.add(hip ? 'hip' : 'roof', roof, x, eaves + 0.17 * scale, z, w * 1.16, 0.32 * scale, d * 1.24);
  parts.add('box', '#75372D', x, eaves + 0.33 * scale, z, w * (hip ? 0.62 : 1.17), 0.04, 0.05);
  parts.add('box', '#9C6042', x - w * 0.29, eaves + 0.23 * scale, z - 0.12, 0.105, 0.39, 0.13);
  parts.add('box', '#473F3A', x - w * 0.29, eaves + 0.43 * scale, z - 0.12, 0.14, 0.05, 0.16);

  parts.add('box', trim, x, y + 0.18 * scale, front, w * 0.19, scale * 0.34, 0.04);
  parts.add('box', '#C4B69D', x, y + 0.04, front + 0.07, w * 0.34, 0.075, 0.15);
  for (const side of [-1, 1]) {
    const windowX = x + w * 0.31 * side;
    for (let floor = 0; floor < floors; floor++) {
      const level = y + (0.26 + floor * 0.34) * scale;
      parts.add('box', '#35515C', windowX, level, z, w * 0.155, 0.17 * scale, d + 0.018);
      parts.add('box', '#35515C', x, level, z + d * side * 0.22, w + 0.018, 0.16 * scale, 0.12);
      parts.add('box', '#FFEDC4', windowX, level, front + 0.012, 0.014, 0.17 * scale, 0.022);
      parts.add('box', trim, windowX, level - 0.092 * scale, front + 0.017, 0.21 * scale, 0.028, 0.055);
    }
  }
  if (floors === 2) {
    parts.add('box', trim, x, y + 0.45 * scale, front + 0.08, w * 0.93, 0.045, 0.21);
    parts.add('box', trim, x, y + 0.56 * scale, front + 0.16, w * 0.93, 0.035, 0.04);
    for (let i = -3; i <= 3; i++) {
      parts.add('box', trim, x + i * w * 0.144, y + 0.5 * scale, front + 0.16, 0.025, 0.12, 0.03);
    }
  }
  if (variant % 3 === 0 || scale > 1) {
    for (const dx of [0.06, 0.27]) {
      parts.add('box', '#28455E', x + w * dx, eaves + 0.19 * scale, z + d * 0.31, w * 0.19, 0.022, d * 0.51, 0.67);
    }
    parts.add('box', walls, x - w * 0.22, eaves + 0.13 * scale, z + d * 0.35, w * 0.18, 0.19 * scale, d * 0.36);
    parts.add('box', '#42596B', x - w * 0.22, eaves + 0.15 * scale, z + d * 0.54, w * 0.1, 0.09 * scale, 0.015);
    parts.add('roof', roof, x - w * 0.22, eaves + 0.27 * scale, z + d * 0.36, d * 0.45, 0.105 * scale, w * 0.26, 0, Math.PI / 2);
  }
}

function makeFacade() {
  return makeTexture(256, 512, ctx => {
    ctx.fillStyle = '#9CACAE';
    ctx.fillRect(0, 0, 256, 512);
    const reflection = ctx.createLinearGradient(0, 0, 100, 512);
    reflection.addColorStop(0, '#A4D5E6');
    reflection.addColorStop(0.42, '#578DA5');
    reflection.addColorStop(1, '#253E52');
    for (let i = 0; i < 8; i++) for (let j = 0; j < 12; j++) {
      const x = i * 32, y = j * 512 / 12;
      ctx.fillStyle = reflection;
      ctx.fillRect(x + 1, y, 30, 38);
      ctx.fillStyle = ['#132F4738', '#E5F3F316', '#27435845', '#CDE8EB44'][(i * 7 + j * 5 + i * j) % 4];
      ctx.fillRect(x + 1, y, 30, 38);
      ctx.fillStyle = (i * 3 + j * 7) % 13 === 0 ? '#FFEBB9' : '#EAECE58C';
      ctx.fillRect(x + 1, y, 30, (i + j) % 7 ? 3 : 21);
      ctx.fillStyle = '#182D42';
      ctx.fillRect(x, y + 37, 32, 3);
    }
  });
}

function tower(group: THREE.Group, parts: ModelParts, facade: THREE.Texture,
    x: number, y: number, z: number, h: number, variant: number) {
  const style = variant % 4;
  const shell = new THREE.MeshStandardMaterial({
    map: facade, metalness: 0.09, roughness: 0.22,
    color: ['#E9F6FB', '#BADDD8', '#F0D6BB', '#C4D9F9'][style],
  });
  const trim = ['#FAF6E7', '#426663', '#AE7650', '#E0DFD5'][style];
  let width = 1.09 + (variant % 3) * 0.07;
  const tiers = h > 3.4 ? [0.46, 0.34, 0.2] : h > 2.1 ? [0.66, 0.34] : [1];
  parts.add('box', '#B4B5AB', x, y + 0.05, z, 1.47, 0.1, 1.32);
  parts.add('box', '#32414B', x, y + 0.19, z + 0.52, 0.53, 0.37, 0.19);
  parts.add('box', trim, x, y + 0.4, z + 0.55, 0.69, 0.045, 0.24);
  for (const fraction of tiers) {
    const height = h * fraction;
    const depth = width * 0.85;
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const uv = geometry.attributes.uv;
    const floors = Math.max(2, Math.round(height / 0.22));
    for (let i = 0; i < uv.count; i++) {
      uv.setY(i, uv.getY(i) * floors / 12 + (12 - floors) / 12);
    }
    const block = new THREE.Mesh(geometry, shell);
    block.castShadow = block.receiveShadow = true;
    block.position.set(x, y + height / 2, z);
    group.add(block);
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        parts.add('box', trim, x + side * width / 2, y + height / 2, z + end * depth / 2, 0.055, height, 0.055);
      }
      if (style === 0 || style === 3) {
        parts.add('box', trim, x + side * width * 0.24, y + height / 2, z, 0.042, height, depth + 0.064);
      }
    }
    if (style === 1 || style === 2) {
      for (let i = 2; i < floors; i += 2) {
        parts.add('box', trim, x, y + i * height / floors, z, width + 0.09, 0.042, depth + 0.09);
      }
    }
    y += height;
    parts.add('box', '#E6E3DC', x, y, z, width + 0.11, 0.075, depth + 0.11);
    parts.add('box', '#79888B', x, y + 0.038, z, width - 0.042, 0.018, depth - 0.042);
    width *= 0.83;
  }
  if (variant % 4 === 0) {
    parts.add('round', '#365453', x, y + 0.062, z, 0.74, 0.04, 0.74);
    for (const dx of [-0.13, 0.13]) parts.add('box', '#FFFBE5', x + dx, y + 0.09, z, 0.065, 0.02, 0.4);
    parts.add('box', '#FFFBE5', x, y + 0.09, z, 0.29, 0.02, 0.065);
  } else if (variant % 4 === 1) {
    parts.add('round', '#695743', x, y + 0.24, z, 0.32, 0.38, 0.32);
    parts.add('fir', '#385C5A', x, y + 0.48, z, 0.42, 0.13, 0.42);
  } else {
    for (const dx of [-0.17, 0.17]) {
      parts.add('box', '#939E9E', x + dx, y + 0.12, z, 0.28, 0.2, 0.4);
      parts.add('round', '#293E46', x + dx, y + 0.23, z, 0.2, 0.03, 0.2);
    }
  }
  if (h > 2.5) {
    parts.add('round', '#536067', x - 0.3, y + 0.36, z - 0.25, 0.04, 0.66, 0.04);
    parts.add('lamp', '#FF4520', x - 0.3, y + 0.71, z - 0.25, 0.105, 0.105, 0.105);
  }
}

function bridge(parts: ModelParts, basin: ReturnType<typeof buildBasin>, u: number, truss: boolean) {
  const start = basin.left(u) - 0.55, end = basin.right(u) + 0.55;
  const length = end - start;
  const yaw = basin.eastWest ? -Math.PI / 2 : 0;
  const center = basin.point(u, (start + end) / 2);
  const steel = truss ? '#905343' : '#346665';
  parts.add('box', '#A69D89', center.x, 0.1, center.y, length, 0.2, 0.76, 0, yaw);
  for (let i = 1; i < 4; i++) {
    const p = basin.point(u, start + length * i / 4);
    parts.add('box', '#8F9085', p.x, -0.27, p.y, 0.21, 0.72, 0.72, 0, yaw);
  }
  const steps = 12;
  const arch = (i: number) => 0.26 + (truss ? (i % 2) * 0.58 : Math.sin(Math.PI * i / steps) * 0.88);
  for (const side of [-0.34, 0.34]) {
    parts.add('box', steel, center.x + (basin.eastWest ? side : 0), truss ? 0.84 : 0.29,
      center.y + (basin.eastWest ? 0 : side), length, 0.065, 0.06, 0, yaw);
    for (let i = 0; i < steps; i++) {
      const p = basin.point(u + side, start + (i + 0.5) * length / steps);
      const dy = arch(i + 1) - arch(i);
      const mid = arch(i) + dy / 2;
      parts.add('box', steel, p.x, mid, p.y, Math.hypot(length / steps, dy) + 0.035, 0.072, 0.064,
        0, yaw, Math.atan2(dy, length / steps));
      if (!truss) parts.add('box', steel, p.x, mid / 2 + 0.1, p.y, 0.036, mid - 0.2, 0.036);
    }
  }
}

function furnishRoads(group: THREE.Group, roads: ReturnType<typeof buildSurroundings>) {
  const parts = new ModelParts();
  for (const { x, y, z, yaw, variant, driveLength, driveRise } of roads.lots) {
    parts.at(x, y, z, yaw, () => {
      const scale = 0.87 + (variant % 6) * 0.052;
      parts.add('box', '#A49B82', 0, -0.26, 0, 1.29, 0.5, 1.08);
      parts.add('box', '#AFB96E', 0, -0.018, 0, 1.35, 0.05, 1.15);
      house(parts, 0, 0, 0, variant, scale);
      parts.add('box', '#536E41', -0.59, 0.08, 0.28, 0.11, 0.17, 0.63);
      parts.add('box', '#DCD1AD', 0, driveRise / 2, 0.48 + driveLength / 2,
        0.27, 0.045, Math.hypot(driveLength, driveRise), -Math.atan2(driveRise, driveLength));
      if (variant % 4) {
        const h = 0.57 + (variant % 7) * 0.064;
        const leaf = ['#377052', '#67874D', '#BC8D38', '#8D9C4C'][variant % 7 % 4];
        parts.add('round', '#745139', 0.59, h * 0.22, 0.53, 0.064, h * 0.52, 0.064);
        parts.add('ball', leaf, 0.59, h * 0.68, 0.53, h * 0.57, h * 0.78, h * 0.61);
        parts.add('ball', leaf, 0.5, h * 0.56, 0.63, h * 0.46, h * 0.46, h * 0.44);
      }
    });
  }
  roads.bridges.forEach(({ x, y, z, nx, nz, width }, i) => {
    parts.at(x, y, z, Math.atan2(nx, nz), () => {
      parts.add('box', '#797F7A', 0, -0.088, 0, 0.18, 0.16, width);
      if (i % 8 === 0) parts.add('round', '#828580', 0, -0.5, 0, 0.3, 0.91, 0.68);
      for (const side of [-1, 1]) {
        parts.add('box', '#316663', 0, 0.146, side * width * 0.47, 0.18, 0.057, 0.05);
        if (i % 2 === 0) parts.add('box', '#45615A', 0, 0.06, side * width * 0.47, 0.045, 0.15, 0.05);
      }
    });
  });
  for (const { x, y, z, nx, nz } of roads.approaches) {
    parts.at(x, y, z, Math.atan2(nx, nz), () => {
      parts.add('round', '#576369', 0, 0.24, 0.45, 0.047, 0.7, 0.047);
      parts.add('box', '#F4F1DC', 0, 0.54, 0.45, 0.51, 0.26, 0.045);
      parts.add('box', '#166953', 0, 0.54, 0.45, 0.47, 0.22, 0.053);
      parts.add('box', '#FFF5D8', 0, 0.54, 0.45, 0.3, 0.034, 0.06);
      for (const sign of [-1, 1]) parts.add('box', '#FFF5D8', -0.12, 0.54 + sign * 0.035, 0.45,
        0.116, 0.035, 0.06, 0, 0, sign * 0.71);
    });
  }
  parts.mount(group);
}

function populateValley(group: THREE.Group, scenario: ScenarioPreset, ripples: THREE.Texture, tasks: MissionTask[]) {
  const basin = buildBasin(group, scenario, ripples);
  const parts = new ModelParts();
  const elevation = buildTerraces(group, parts, scenario, basin.paper);
  let seed = 2308;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const reserved = [...tasks.map(t => t.coord), ...scenario.drones.map(d => d.depot)]
    .map(p => gridToWorld(p.x, p.y));
  const pump = tasks.find(task => task.id === 'hw-pump');
  const pumpYard = pump && gridToWorld(pump.coord.x, pump.coord.y).add(new THREE.Vector3(-0.75, 0, -0.42));
  const available = (x: number, z: number, margin: number) => {
    if (pumpYard && Math.abs(x - pumpYard.x) < 1.54 + margin && Math.abs(z - pumpYard.z) < 0.94 + margin) return false;
    const p = basin.point(x, z);
    return (p.y < basin.left(p.x) - margin || p.y > basin.right(p.x) + margin)
      && reserved.every(r => Math.hypot(x - r.x, z - r.z) > margin + 0.82);
  };
  const avenues = [-12, -6, 0, 6, 12];
  const streets = [-8, -4, 0, 4, 8];
  for (const vertical of [true, false]) {
    const extent = vertical ? 12 : 18;
    for (const street of vertical ? avenues : streets) {
      for (let i = -extent + 0.25; i < extent; i += 0.5) {
        const x = vertical ? street : i, z = vertical ? i : street;
        const p = basin.point(x, z);
        if (p.y > basin.left(p.x) && p.y < basin.right(p.x)) continue;
        const y = elevation(x, z);
        const yaw = vertical ? Math.PI / 2 : 0;
        parts.add('box', '#8F928C', x, y - 0.05, z, 0.5, 0.13, 0.44, 0, yaw);
        const crossStreet = vertical ? streets : avenues;
        if (crossStreet.some(c => Math.abs(c - i) < 0.5)) continue;
        parts.add('box', '#FFF9E6', x, y + 0.021, z, 0.22, 0.012, 0.023, 0, yaw);
        for (const side of [-1, 1]) {
          parts.add('box', '#D1CCBA', x + (vertical ? side * 0.27 : 0), y + 0.016,
            z + (vertical ? 0 : side * 0.27), 0.5, 0.044, 0.1, 0, yaw);
        }
        if (crossStreet.some(c => Math.abs(c - i) === 0.75)) {
          for (let stripe = -2; stripe <= 2; stripe++) {
            parts.add('box', '#F7F0D9', x + (vertical ? stripe * 0.073 : 0), y + 0.023,
              z + (vertical ? 0 : stripe * 0.073), 0.14, 0.012, 0.043, 0, yaw);
          }
        } else if (Math.abs(Math.round(x * 11 + z * 19)) % 19 === 1 && available(x, z, 0.5)) {
          const body = ['#F7EFDF', '#9B4836', '#35546A'][Math.abs(Math.round(i)) % 3];
          const cx = vertical ? x + 0.11 : x, cz = vertical ? z : z - 0.11;
          parts.add('box', body, cx, y + 0.084, cz, 0.32, 0.1, 0.15, 0, yaw);
          parts.add('box', '#39464C', cx, y + 0.145, cz, 0.2, 0.06, 0.14, 0, yaw);
          parts.add('box', body, cx, y + 0.176, cz, 0.14, 0.02, 0.14, 0, yaw);
        }
      }
    }
  }
  if (!basin.coastal) {
    bridge(parts, basin, basin.eastWest ? -6 : -4, false);
    bridge(parts, basin, basin.eastWest ? 6 : 4, true);
  }

  function tree(x: number, z: number, size: number) {
    const y = elevation(x, z);
    const color = ['#2B5944', '#467156', '#7D914B', '#A0A55B', '#C48B37', '#46644B'][Math.floor(random() * 6)];
    const fir = random() < 0.42;
    if (!available(x, z, 0.19)) return;
    parts.add('round', '#795C40', x, y + size * 0.23, z, 0.07, size * 0.47, 0.07);
    parts.add(fir ? 'fir' : 'ball', color, x, y + size * 0.61, z, size * 0.62, size * 0.87, size * 0.62);
    if (fir) {
      parts.add('fir', color, x, y + size * 0.89, z, size * 0.47, size * 0.82, size * 0.47);
    } else {
      for (const sign of [-1, 1]) {
        parts.add('ball', color, x + sign * size * 0.19, y + size * (0.62 + sign * 0.08),
          z - sign * size * 0.09, size * 0.44, size * 0.56, size * 0.48);
      }
    }
  }
  const facade = makeFacade();
  const centerX = basin.coastal ? 4 : 10;
  for (let blockX = -15; blockX <= 15; blockX += 6) {
    for (let blockZ = -10; blockZ <= 10; blockZ += 4) {
      // A new task only displaces scenery on its own lot.
      seed = (blockX + 18) * 20593 + (blockZ + 12) * 7307;
      const park = random() < (blockX < -6 ? 0.64 : 0.22);
      for (const dx of [-1.62, 0, 1.62]) for (const dz of [-0.84, 0.84]) {
        const x = blockX + dx, z = blockZ + dz;
        seed = Math.round((x + 18) * 34139 + (z + 12) * 6431);
        const serial = Math.floor(random() * 160);
        const radius = Math.hypot(x - centerX, z + 2);
        const y = elevation(x, z);
        if (!available(x, z, 0.78)) continue;
        if (radius < 4.55 && random() < 0.87) {
          tower(group, parts, facade, x, y, z, 1.28 + (1 - radius / 5) * (2.5 + random() * 3.3), serial);
        } else if (!park && random() < 0.79) {
          const outer = Math.hypot(x / 18, z / 12) > 0.94;
          const yaw = outer ? 0.48 * Math.sign(x * z) + Math.sin(serial) * 0.18 : 0;
          parts.at(x, y, z, yaw, () => {
            house(parts, 0, 0, 0, serial, 0.86 + random() * (outer ? 0.17 : 0.35));
            parts.add('box', '#778755', 0, 0.09, 0.59, 1.05, 0.18, 0.12);
          });
          tree(x + 0.61, z - 0.27, 0.54 + random() * 0.35);
        } else {
          const count = 2 + Math.floor(random() * 5);
          for (let k = 0; k < count; k++) tree(x + random() - 0.5, z + random() - 0.5, 0.51 + random() * 0.7);
        }
      }
    }
  }
  seed = 15741;
  for (let u = basin.eastWest ? -17 : -11; u < (basin.eastWest ? 17 : 11); u += 0.34) {
    if (Math.abs(u % (basin.eastWest ? 6 : 4)) < 0.6) continue;
    for (const sign of basin.coastal ? [-1] : [-1, 1]) {
      const bank = sign < 0 ? basin.left(u) : basin.right(u);
      const p = basin.point(u, bank + sign * (0.35 + random() * 0.37));
      tree(p.x, p.y, 0.38 + random() * 0.54);
    }
  }
  parts.mount(group);
  return { elevation, basin };
}

const DRONE_DESIGNS = {
  K01: { width: 0.85, height: 0.48, length: 1.31, armX: 1.02, armZ: 0.84, rotor: 1, shell: '#FAF6E9', accent: '#D75939' },
  K02: { width: 0.60, height: 0.30, length: 1.47, armX: 0.85, armZ: 0.77, rotor: 0.83, shell: '#242F45', accent: '#74DAEC' },
  K03: { width: 0.88, height: 0.47, length: 1.24, armX: 1.04, armZ: 0.88, rotor: 1.02, shell: '#E1E4D9', accent: '#D69446' },
  K04: { width: 0.73, height: 0.39, length: 1.43, armX: 0.97, armZ: 0.88, rotor: 0.95, shell: '#D9CEEE', accent: '#AC7FE1' },
} satisfies Record<DroneId, {
  width: number; height: number; length: number; armX: number; armZ: number;
  rotor: number; shell: string; accent: string;
}>;

// Local forward is -Z. Navigation lights stay on the craft's port and starboard sides.
class DroneModel3D extends THREE.Group {
  private rotors: { rotor: THREE.Group; disc: THREE.Mesh }[] = [];
  private lights: THREE.Mesh[] = [];
  private heading = 0;
  private noseDepth: number;

  constructor(id: DroneId, livery: string) {
    super();
    const parts = new ModelParts();
    const design = DRONE_DESIGNS[id];
    this.noseDepth = design.length / 2 + 0.18;
    const carbon = makeTexture(32, 32, ctx => {
      ctx.fillStyle = '#202C37';
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = '#39444A';
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillRect(16, 16, 16, 16);
    });
    carbon.repeat.set(7, 13);
    const body = new THREE.Mesh(new RoundedBoxGeometry(design.width, design.height, design.length, 4, design.height * 0.46),
      new THREE.MeshStandardMaterial({ map: carbon, roughness: 0.36, metalness: 0.25 }));
    body.castShadow = true;
    this.add(body);
    const { accent } = design;
    const shoulder = design.width / 2;
    const shellBase = design.height / 2;
    const graphite = '#1E2931', white = '#FFF9E9';
    const shell = new THREE.Mesh(new RoundedBoxGeometry(design.width * 0.88, design.height * 0.49, design.length * 0.86, 4, design.height * 0.23),
      new THREE.MeshStandardMaterial({ color: design.shell, roughness: 0.32, metalness: 0.06 }));
    shell.position.set(0, shellBase * 0.88, 0.044);
    shell.castShadow = true;
    this.add(shell);
    for (const side of [-1, 1]) for (let i = 0; i < 5; i++) {
      parts.add('box', '#63777F', side * (shoulder - 0.035), shellBase * 0.54, 0.19 + i * 0.067, 0.12, 0.036, 0.025, 0, side * 0.16);
    }
    for (const side of [-1, 1]) {
      parts.add('box', '#637073', side * shoulder * 0.71, shellBase * 1.35, 0.17, 0.028, 0.022, 0.54);
      parts.add('box', '#E5B64C', side * shoulder * 0.70, 0.034, design.length * 0.47, 0.099, 0.093, 0.055);
    }
    parts.add('box', livery, 0, shellBase * 1.41, 0.12, design.width * 0.54, 0.04, 0.63);
    parts.add('box', accent, 0, shellBase, -design.length * 0.36, design.width * 0.77, 0.064, 0.19);
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(0.06, -0.045);
    bladeShape.quadraticCurveTo(0.26, -0.096, 0.49, -0.054);
    bladeShape.quadraticCurveTo(0.59, -0.033, 0.61, 0.022);
    bladeShape.quadraticCurveTo(0.42, 0.074, 0.06, 0.032);
    bladeShape.closePath();
    const blade = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.018, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 1, curveSegments: 6,
    });
    blade.rotateX(-Math.PI / 2);
    const bladeMat = new THREE.MeshStandardMaterial({ color: '#303A41', roughness: 0.45 });
    const tipMat = new THREE.MeshStandardMaterial({ color: '#F6C554', roughness: 0.5 });
    const tip = new THREE.BoxGeometry(0.075, 0.023, 0.072);
    const blur = new THREE.MeshBasicMaterial({ color: '#304A53', transparent: true, opacity: 0.15,
      depthWrite: false, side: THREE.DoubleSide });
    for (const side of [-1, 1]) {
      const skidY = id === 'K02' ? -0.31 : -0.49;
      const skidX = shoulder + 0.033;
      parts.add('box', graphite, side * (skidX - 0.046), (skidY - shellBase) / 2, 0.04,
        0.060, Math.abs(skidY + shellBase) + 0.14, 0.079, 0, 0, side * 0.25);
      parts.add('box', graphite, side * skidX, skidY, 0.04, 0.074, 0.058, 0.81);
      parts.add('box', '#77858A', side * skidX, skidY + 0.036, 0.11, 0.056, 0.033, 0.56);
      for (const end of [-1, 1]) {
        const x = side * design.armX, z = end * design.armZ;
        const yaw = -Math.atan2(z, x);
        const armLength = Math.hypot(x, z);
        parts.add('box', graphite, x * 0.56, 0.04, z * 0.56, armLength, 0.13, 0.17, 0, yaw);
        parts.add('box', '#586673', x * 0.55, -0.045, z * 0.55, armLength * 0.87, 0.038, 0.09, 0, yaw);
        parts.add('box', accent, x * 0.69, 0.12, z * 0.69, armLength * 0.28, 0.055, 0.195, 0, yaw);
        parts.add('round', graphite, x, 0.078, z, 0.34, 0.26, 0.34);
        parts.add('round', '#A8B3B7', x, 0.195, z, 0.275, 0.095, 0.275);
        parts.add('round', '#AC7849', x, 0.047, z, 0.302, 0.062, 0.302);
        parts.add('round', '#263945', x, 0.248, z, 0.22, 0.038, 0.22);
        parts.add('round', accent, x, 0.31, z, 0.132, 0.1, 0.132);
        for (const offset of [-0.075, 0.075]) {
          parts.add('round', '#ECEDE0', x + offset, 0.26, z + offset, 0.024, 0.02, 0.024);
        }
        const rotor = new THREE.Group();
        rotor.position.set(x, 0.29, z);
        rotor.scale.setScalar(design.rotor);
        for (const angle of [0, Math.PI]) {
          const propeller = new THREE.Mesh(blade, bladeMat);
          propeller.rotation.y = angle;
          propeller.castShadow = true;
          const marker = new THREE.Mesh(tip, tipMat);
          marker.position.set(0.547, 0.023, 0.008);
          propeller.add(marker);
          rotor.add(propeller);
        }
        const disc = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.61, 36), blur);
        disc.rotation.x = -Math.PI / 2;
        disc.raycast = () => {};
        rotor.add(disc);
        this.rotors.push({ rotor, disc });
        this.add(rotor);
      }
    }
    const nose = -design.length / 2;
    parts.add('round', '#252F38', 0, -0.038, nose, 0.25, 0.14, 0.25, Math.PI / 2);
    parts.add('round', '#738C96', 0, -0.038, nose - 0.073, 0.178, 0.04, 0.178, Math.PI / 2);
    parts.add('round', '#295775', 0, -0.038, nose - 0.108, 0.128, 0.035, 0.128, Math.PI / 2);
    parts.add('ball', '#8ED2E3', -0.022, -0.008, nose - 0.128, 0.042, 0.025, 0.019);
    plaque(this, id, 0, shellBase * 1.41 + 0.022, 0.18, 0.29);
    this.children.at(-1)!.rotation.x = -Math.PI / 2;
    if (id === 'K01') {
      // A medical supply case and a separate downward thermal camera.
      const caseMat = new THREE.MeshStandardMaterial({ color: '#EDEADB', roughness: 0.54 });
      const supplyCase = new THREE.Mesh(new RoundedBoxGeometry(0.58, 0.31, 0.71, 4, 0.065), caseMat);
      supplyCase.position.set(0, -0.29, 0.16);
      supplyCase.castShadow = true;
      this.add(supplyCase);
      for (const x of [-0.28, 0.28]) {
        parts.add('box', '#177262', x, -0.278, 0.16, 0.03, 0.265, 0.62);
        parts.add('box', white, x * 1.06, -0.275, 0.16, 0.014, 0.19, 0.18);
        parts.add('box', '#126457', x * 1.09, -0.275, 0.16, 0.018, 0.125, 0.04);
        parts.add('box', '#126457', x * 1.09, -0.275, 0.16, 0.018, 0.04, 0.125);
      }
      parts.add('box', '#1E4F4C', 0, -0.29, 0.516, 0.27, 0.15, 0.034);
      parts.add('box', '#D3A456', 0, -0.29, 0.534, 0.11, 0.04, 0.017);
      parts.add('ball', '#394551', 0, -0.265, -0.49, 0.41, 0.28, 0.39);
      for (const side of [-1, 1]) parts.add('round', side === 1 ? '#CB923F' : '#577ABB',
        side * 0.08, -0.27, -0.68, 0.11, 0.06, 0.11, Math.PI / 2);
    } else if (id === 'K02') {
      for (const side of [-1, 1]) {
        parts.add('box', '#384B60', side * 0.24, -0.027, -0.17, 0.16, 0.11, 0.58, 0, side * -0.15);
        parts.add('box', '#6DD4E1', side * 0.264, 0.048, -0.20, 0.175, 0.042, 0.51, 0, side * -0.15);
        parts.add('box', '#748E9D', side * 0.219, -0.01, 0.617, 0.105, 0.09, 0.17);
      }
      parts.add('box', '#121D2E', 0, -0.16, 0.12, 0.42, 0.14, 0.54);
    } else if (id === 'K03') {
      const domeY = design.height / 2 + 0.32;
      parts.add('round', white, 0, domeY, 0.03, 0.43, 0.21, 0.43);
      parts.add('round', '#107A91', 0, domeY + 0.014, 0.03, 0.458, 0.095, 0.458);
      parts.add('round', '#334E56', 0, domeY + 0.13, 0.03, 0.32, 0.055, 0.32);
      for (const x of [-0.30, 0.30]) parts.add('box', '#A49B75', x, -0.194, 0.02, 0.116, 0.18, 0.51);
    } else {
      for (const x of [-0.20, 0.20]) {
        parts.add('round', graphite, x, 0.55, 0.32, 0.045, 0.58, 0.045);
        parts.add('ball', white, x, 0.82, 0.32, 0.185, 0.12, 0.18);
        parts.add('box', '#372E4D', x, -0.124, 0.18, 0.26, 0.20, 0.62);
      }
      parts.add('box', '#9481B4', 0, -0.279, 0.31, 0.42, 0.11, 0.31);
    }
    parts.mount(this);
    for (const [index, color] of ['#FF1E11', '#00FF89', '#FFFFFF'].entries()) {
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.088, 8, 6),
        new THREE.MeshBasicMaterial({ color, toneMapped: false }));
      led.position.set(index === 2 ? 0 : (index ? 1 : -1) * (design.armX + 0.124),
        0.13, index === 2 ? design.length * 0.48 : -design.armZ);
      this.lights.push(led);
      this.add(led);
    }
    this.rotation.order = 'YXZ';
    this.heading = id === 'K03' ? -0.78 : -1.99;
    this.rotation.y = this.heading;
  }

  rotorCenter(index: number) {
    return this.rotors[index]?.rotor.getWorldPosition(new THREE.Vector3()) ?? null;
  }

  rotorAt(hit: THREE.Intersection) {
    for (let part: THREE.Object3D | null = hit.object; part && part !== this; part = part.parent) {
      const index = this.rotors.findIndex(({ rotor }) => rotor === part);
      if (index !== -1) return index;
    }
    // Motor housings are instanced with the rest of the airframe.
    const localPoint = this.worldToLocal(hit.point.clone());
    return this.rotors.findIndex(({ rotor }) => rotor.position.distanceTo(localPoint) < 0.24);
  }

  mountPilotCamera(camera: THREE.PerspectiveCamera, steadyAltitude: number) {
    // Match the nose direction while leveling roll and filtering the decorative bob.
    const yaw = this.rotation.y;
    const depth = this.noseDepth * this.scale.x;
    camera.position.set(this.position.x - Math.sin(yaw) * depth, steadyAltitude - 0.035,
      this.position.z - Math.cos(yaw) * depth);
    camera.rotation.set(-0.29, yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
  }

  fly(vx: number, vz: number, seconds: number, dt: number, reduced: boolean, inspecting: boolean) {
    const moving = Math.hypot(vx, vz) > 0.001;
    if (moving) this.heading = Math.atan2(-vx, -vz);
    const delta = this.heading - this.rotation.y;
    const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
    const weight = reduced ? 1 : 1 - Math.exp(-dt * 7);
    this.rotation.y += turn * weight;
    this.rotation.x += ((moving && !reduced ? -0.12 : 0) - this.rotation.x) * weight;
    this.rotation.z += ((reduced ? 0 : clamp(turn, -0.35, 0.35)) - this.rotation.z) * weight;
    this.rotors.forEach(({ rotor, disc }, i) => {
      rotor.rotation.y = i * 0.93 + (reduced || inspecting ? 0 : seconds * (i === 1 || i === 2 ? -42 : 42));
      disc.visible = !reduced && !inspecting;
    });
    this.lights.forEach((led, i) => {
      led.visible = reduced || inspecting || i < 2 || seconds % 1.45 < 0.19;
    });
  }
}

function corridor(curve: THREE.CurvePath<THREE.Vector3>, color: string, returning: boolean) {
  const length = curve.getLength();
  const geo = new THREE.TubeGeometry(curve, Math.max(36, Math.ceil(length * 10)),
    returning ? 0.065 : 0.128, 8, false);
  const texture = makeTexture(256, 128, ctx => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, returning ? 149 : 256, 128);
    if (!returning) {
      ctx.strokeStyle = '#FFFFFFE0';
      ctx.lineWidth = 9;
      for (const center of [32, 96]) {
        ctx.beginPath();
        ctx.moveTo(96, center - 32);
        ctx.lineTo(119, center);
        ctx.lineTo(96, center + 32);
        ctx.stroke();
      }
    }
  });
  texture.repeat.x = Math.max(1, length / (returning ? 0.82 : 3.7));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    map: texture, transparent: true, opacity: returning ? 0.74 : 0.93, depthWrite: false, toneMapped: false,
  }));
  mesh.renderOrder = returning ? 2 : 3;
  if (!returning) {
    const glow = new THREE.Mesh(new THREE.TubeGeometry(curve, geo.parameters.tubularSegments, 0.205, 6),
      new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, opacity: 0.19 }));
    mesh.add(glow);
  }
  return mesh;
}

function disposeContents(group: THREE.Object3D, shadows: CSM, shared: THREE.Texture[] = []) {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  group.traverse(obj => {
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line)) return;
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    obj.geometry.dispose();
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of list) materials.add(mat);
  });
  for (const mat of materials) {
    shadows.shaders.delete(mat);
    for (const value of Object.values(mat)) {
      if (value instanceof THREE.Texture && !shared.includes(value)) textures.add(value);
    }
    mat.dispose();
  }
  for (const texture of textures) texture.dispose();
  group.clear();
}

function createTerrainTopTexture(scenario: ScenarioPreset): THREE.CanvasTexture {
  const cw = 1440;
  const ch = 960;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;

  const sx = cw / GRID_COLS;
  const sy = ch / GRID_ROWS;

  // Warm Drafting Vellum base
  ctx.fillStyle = '#E6E4D3';
  ctx.fillRect(0, 0, cw, ch);
  // Slightly uneven garden plots soften the transition into the foothills.
  for (let col = 0; col < 6; col++) for (let row = 0; row < 6; row++) {
    const shade = (col * 31 + row * 5 + row * col) % 7;
    ctx.fillStyle = ['#CDD2A6', '#C2CA94', '#DAD7BA', '#CCD2A7', '#E3DFC8', '#CAD5AF', '#D7D3AE'][shade];
    ctx.beginPath();
    ctx.roundRect((6 * col + 0.32) * sx, (4 * row + 0.32) * sy, 5.36 * sx, 3.36 * sy, 11);
    ctx.fill();
  }

  // Feather the outer plots into the meadows rather than tracing the grid boundary.
  ctx.save();
  ctx.scale(cw / 2, ch / 2);
  const edge = ctx.createRadialGradient(1, 1, 0.76, 1, 1, 1.18);
  edge.addColorStop(0, '#BFC78A00');
  edge.addColorStop(1, '#BFC78A');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, 2, 2);
  ctx.restore();

  // Subtle paper grain speckle
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.fillStyle = 'rgba(20, 21, 23, 0.025)';
  for (let i = 0; i < 38000; i++) {
    const px = rand() * cw;
    const py = rand() * ch;
    ctx.fillRect(px, py, 2, 2);
  }

  // Minor 100 m etched grid lines
  ctx.strokeStyle = 'rgba(255, 253, 241, 0.24)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= GRID_COLS; x++) {
    const px = x * sx;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, ch);
  }
  for (let y = 0; y <= GRID_ROWS; y++) {
    const py = y * sy;
    ctx.moveTo(0, py);
    ctx.lineTo(cw, py);
  }
  ctx.stroke();

  // Contours + echo lines etched softly onto paper surface
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const poly of scenario.contourPolylines) {
    if (poly.length < 2) continue;
    const pts = poly.map((c) => ({ x: (c.x + 0.5) * sx, y: (c.y + 0.5) * sy }));
    ctx.strokeStyle = '#DDD7C8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      ctx.quadraticCurveTo(
        pts[i].x,
        pts[i].y,
        (pts[i].x + pts[i + 1].x) / 2,
        (pts[i].y + pts[i + 1].y) / 2,
      );
    }
    ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
    ctx.stroke();
  }

  // Major 1 km grid lines
  ctx.strokeStyle = 'rgba(182, 175, 158, 0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = 0; x < GRID_COLS; x += 10) {
    const px = (x + 0.5) * sx;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, ch);
  }
  for (let y = 0; y < GRID_ROWS; y += 10) {
    const py = (y + 0.5) * sy;
    ctx.moveTo(0, py);
    ctx.lineTo(cw, py);
  }
  ctx.stroke();

  // Corner brackets etched onto slab
  const brk = 36;
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.45)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(16, 16 + brk);
  ctx.lineTo(16, 16);
  ctx.lineTo(16 + brk, 16);
  ctx.moveTo(cw - 16 - brk, 16);
  ctx.lineTo(cw - 16, 16);
  ctx.lineTo(cw - 16, 16 + brk);
  ctx.moveTo(16, ch - 16 - brk);
  ctx.lineTo(16, ch - 16);
  ctx.lineTo(16 + brk, ch - 16);
  ctx.moveTo(cw - 16 - brk, ch - 16);
  ctx.lineTo(cw - 16, ch - 16);
  ctx.lineTo(cw - 16, ch - 16 - brk);
  ctx.stroke();

  // Sector labels (A, B, C, D)
  ctx.font = '700 22px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(20, 21, 23, 0.42)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  [
    { l: 'SECTOR A', x: 5 * sx },
    { l: 'SECTOR B', x: 15 * sx },
    { l: 'SECTOR C', x: 25 * sx },
    { l: 'SECTOR D', x: 33 * sx },
  ].forEach((s) => ctx.fillText(s.l, s.x, 18));

  // Bottom km ticks
  ctx.font = '600 18px "JetBrains Mono", monospace';
  ctx.textBaseline = 'bottom';
  for (let x = 0; x < GRID_COLS; x += 10) {
    ctx.fillText(`${(x / 10).toFixed(1)} km`, (x + 0.5) * sx, ch - 18);
  }

  // North arrow etched at top-right corner
  const nx = cw - 62;
  const ny = 66;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.58)';
  ctx.beginPath();
  ctx.moveTo(nx, ny - 26);
  ctx.lineTo(nx + 12, ny + 8);
  ctx.lineTo(nx, ny);
  ctx.lineTo(nx - 12, ny + 8);
  ctx.closePath();
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('N', nx, ny + 12);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

// Animated water flow texture
function createValleyMist() {
  const texture = makeTexture(512, 128, ctx => {
    for (let i = 0; i < 90; i++) {
      const x = 80 + (i * 53) % 352;
      const y = 64 + 14 * Math.sin(i * 3.75);
      const radius = 22 + (i * 13) % 25;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, 'rgba(255,255,253,0.18)');
      gradient.addColorStop(1, 'rgba(255,255,253,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
  });
  const mist = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({
    map: texture, transparent: true, opacity: 0.46, depthWrite: false, side: THREE.DoubleSide,
  });
  const geometry = new THREE.PlaneGeometry(25, 8);
  for (const side of [-1, 1]) {
    for (const offset of [-13, 7, 22]) {
      const bank = new THREE.Mesh(geometry, material);
      bank.rotation.x = -Math.PI / 2;
      bank.position.set(offset, 4.4 + Math.abs(offset) * 0.14, side * (19 + Math.abs(offset) * 0.18));
      mist.add(bank);
      const flank = bank.clone();
      flank.rotation.z = Math.PI / 2;
      flank.position.set(side * 27, bank.position.y, offset);
      mist.add(flank);
    }
  }
  return mist;
}

function createWaterFlowTexture() {
  const texture = makeTexture(256, 256, ctx => {
    const image = ctx.createImageData(256, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const u = x * Math.PI / 128, v = y * Math.PI / 128;
      const wave = Math.sin(15 * v + 2 * Math.sin(3 * u + v)) + 0.5 * Math.cos(23 * v + 8 * u + Math.cos(9 * u));
      const i = (y * 256 + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 209 + wave * 30;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  });
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

// Hatched 14% crimson footprint texture for No-Fly Zone floor
function createHatchTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(217, 45, 32, 0.14)';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(217, 45, 32, 0.38)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  for (let d = -size; d < size * 2; d += 22) {
    ctx.moveTo(d, 0);
    ctx.lineTo(d - size, size);
  }
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// Soft radial shadow texture for beneath each drone
function createShadowDiscTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(20, 21, 23, 0.30)');
  grad.addColorStop(0.55, 'rgba(20, 21, 23, 0.12)');
  grad.addColorStop(1, 'rgba(20, 21, 23, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

// Build miniature architectural building/structure mesh for a task site
function addPracticeStopDetails(group: THREE.Group, model: PracticeStop['model']) {
  const parts = new ModelParts();
  const steel = '#46686B', cream = '#F3E6CD', gold = '#DEAC50';
  if (model === 'water-tower') {
    for (const x of [-0.24, 0.24]) for (const z of [-0.24, 0.24]) {
      parts.add('box', '#B8B4A6', x, 0.10, z, 0.16, 0.10, 0.16);
      parts.add('round', steel, x, 0.53, z, 0.062, 0.94, 0.062);
    }
    for (const z of [-0.24, 0.24]) {
      for (const sign of [-1, 1]) parts.add('box', steel, 0, 0.57, z, 0.036, 0.86, 0.036,
        0, 0, sign * 0.58);
    }
    parts.add('round', '#5E8388', 0, 1.16, 0, 0.81, 0.49, 0.81);
    for (const y of [0.95, 1.33]) parts.add('round', cream, 0, y, 0, 0.84, 0.053, 0.84);
    parts.add('ball', '#6F9291', 0, 1.41, 0, 0.78, 0.25, 0.78);
    for (const x of [-0.10, 0.10]) parts.add('round', gold, x, 0.63, 0.35, 0.027, 1.08, 0.027);
    for (let i = 0; i < 9; i++) parts.add('box', gold, 0, 0.16 + i * 0.112, 0.35, 0.20, 0.024, 0.029);
    plaque(group, 'WATER', 0, 1.14, 0.408, 0.36);
  } else if (model === 'greenhouse') {
    const acrylic = new THREE.MeshStandardMaterial({
      color: '#BDE7D4', transparent: true, opacity: 0.32, depthWrite: false, roughness: 0.18,
    });
    for (const z of [-0.29, 0.29]) {
      const shell = new THREE.Mesh(new RoundedBoxGeometry(1.06, 0.49, 0.49, 3, 0.18), acrylic);
      shell.position.set(0, 0.33, z);
      group.add(shell);
      for (let i = -2; i <= 2; i++) {
        for (const side of [-1, 1]) {
          const row = z + side * 0.128;
          parts.add('box', '#7D6449', i * 0.18, 0.115, row, 0.15, 0.08, 0.17);
          parts.add('ball', i % 2 === 0 ? '#5F8E49' : '#859C40', i * 0.18, 0.196, row, 0.16, 0.16, 0.14);
        }
      }
      for (const x of [-0.53, -0.26, 0, 0.26, 0.53]) {
        for (const side of [-1, 1]) {
          parts.add('box', steel, x, 0.23, z + side * 0.224, 0.023, 0.30, 0.024);
          parts.add('box', steel, x, 0.47, z + side * 0.117, 0.022, 0.024, 0.275,
            side * 0.66);
        }
      }
      parts.add('box', cream, 0, 0.557, z, 1.09, 0.025, 0.03);
    }
  } else if (model === 'solar') {
    for (const row of [-0.29, 0.12]) {
      for (const x of [-0.35, 0, 0.35]) {
        parts.add('box', steel, x, 0.165, row, 0.048, 0.18, 0.055);
        parts.at(x, 0.275, row, 0, () => {
          parts.add('box', '#C8C6B5', 0, 0, 0, 0.324, 0.036, 0.30, -0.36);
          parts.add('box', '#234865', 0, 0.022, 0, 0.301, 0.021, 0.276, -0.36);
          for (const offset of [-0.093, 0, 0.093]) {
            parts.add('box', '#6C91A8', offset, 0.037, 0, 0.007, 0.009, 0.273, -0.36);
          }
        });
      }
    }
    parts.add('box', cream, -0.33, 0.21, 0.385, 0.27, 0.27, 0.19);
    parts.add('box', gold, -0.33, 0.24, 0.49, 0.095, 0.08, 0.025);
    parts.add('box', '#BAAA89', 0.1, 0.09, 0.41, 0.54, 0.025, 0.145);
  } else if (model === 'depot' || model === 'boat-depot') {
    parts.add('box', cream, 0, 0.43, -0.14, 1.06, 0.72, 0.73);
    parts.add('roof', steel, 0, 0.85, -0.14, 1.17, 0.22, 0.83);
    for (const x of [-0.254, 0.254]) {
      parts.add('box', '#4C5C61', x, 0.37, 0.233, 0.42, 0.59, 0.026);
      for (let i = 0; i < 8; i++) {
        parts.add('box', '#78888B', x, 0.123 + i * 0.071, 0.252, 0.42, 0.011, 0.02);
      }
      for (const side of [-1, 1]) parts.add('round', gold, x + side * 0.21, 0.154, 0.35, 0.035, 0.16, 0.035);
    }
    parts.add('box', '#B7AE9B', 0, 0.085, 0.404, 1.07, 0.018, 0.29);
    const boat = model === 'boat-depot';
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.225, 0.11, 0.38, 3, 0.055),
      new THREE.MeshStandardMaterial({ color: '#BA553E' }));
    body.position.set(0.24, 0.155, 0.40);
    body.rotation.y = -0.29;
    body.castShadow = true;
    group.add(body);
    parts.at(0.24, 0.155, 0.40, -0.29, () => {
      if (boat) {
        parts.add('box', '#374D59', 0, 0.054, -0.02, 0.144, 0.026, 0.235);
        for (const z of [-0.07, 0.067]) parts.add('box', cream, 0, 0.078, z, 0.138, 0.031, 0.046);
        parts.add('box', '#333F48', 0, 0.033, -0.189, 0.071, 0.091, 0.048);
        parts.add('box', '#BA553E', 0, 0.056, 0.137, 0.109, 0.023, 0.064);
      } else {
        parts.add('box', '#334B5A', 0, 0.079, 0.09, 0.159, 0.067, 0.125);
        parts.add('box', cream, 0, 0.114, 0.09, 0.17, 0.02, 0.126);
        parts.add('box', '#4F4942', 0, -0.043, 0, 0.23, 0.045, 0.273);
      }
    });
    plaque(group, boat ? 'RESCUE' : 'SERVICE', 0, 0.681, 0.257, 0.29);
  } else {
    for (const x of [-0.29, 0.29]) for (const z of [-0.27, 0.23]) {
      parts.add('box', '#8B6F54', x, 0.65, z, 0.065, 1.15, 0.065);
    }
    parts.add('box', '#AA8A65', 0, 0.73, -0.02, 0.77, 0.067, 0.65);
    parts.add('hip', steel, 0, 1.29, -0.02, 0.90, 0.26, 0.78);
    for (const y of [0.89, 1.03]) {
      parts.add('box', cream, 0, y, -0.31, 0.62, 0.035, 0.035);
      for (const x of [-0.31, 0.31]) parts.add('box', cream, x, y, -0.025, 0.035, 0.035, 0.55);
    }
    for (let i = 0; i < 7; i++) {
      parts.add('box', '#B18F6B', 0, 0.13 + i * 0.086, 0.71 - i * 0.069, 0.28, 0.057, 0.088);
    }
    for (const x of [-0.16, 0.16]) {
      parts.add('round', cream, x, 0.27, 0.71, 0.023, 0.27, 0.023);
      parts.add('round', cream, x, 0.84, 0.275, 0.023, 0.35, 0.023);
      parts.add('box', cream, x, 0.614, 0.493, 0.027, 0.025, 0.70, 0.86);
    }
    parts.add('round', '#475D64', 0.19, 0.89, -0.134, 0.035, 0.26, 0.035);
    parts.add('round', '#253D4D', 0.19, 1.051, -0.147, 0.096, 0.20, 0.096, Math.PI / 2);
  }
  parts.mount(group);
}

function createSiteMiniature(task: MissionTask, practice?: PracticeStop): THREE.Group {
  const group = new THREE.Group();
  const name = task.name.toLowerCase();
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#E6E2D8', roughness: 0.85, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#2B2D32', roughness: 0.65, metalness: 0.15 });
  const accentColor = task.priority === 'P1' ? PALETTE.action : task.priority === 'P2' ? '#141517' : '#6B6860';
  const accentMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.45, metalness: 0.1 });

  // Ground plinth
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.08, 1.15), stoneMat);
  base.position.y = 0.04;
  base.receiveShadow = true;
  base.castShadow = true;
  group.add(base);

  if (practice) {
    addPracticeStopDetails(group, practice.model);
  } else if (task.requiredSensor === 'relay' || name.includes('mast') || name.includes('beacon')) {
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.055, 1.45, 6), darkMat);
    const structure = new ModelParts();
    for (const side of [-1, 1]) {
      structure.add('box', '#E6E0D3', side * 0.14, 0.8, 0, 0.045, 1.45, 0.045, 0, 0, side * 0.14);
      for (let tier = 0; tier < 5; tier++) {
        const width = 0.42 - tier * 0.07;
        structure.add('box', '#AD4C36', 0, 0.25 + tier * 0.28, 0, 0.032, Math.hypot(width, 0.28),
          0.032, 0, 0, side * Math.atan2(width, 0.28));
      }
      structure.add('box', '#F7F4EA', side * 0.13, 1.26, 0, 0.08, 0.32, 0.12);
    }
    structure.add('box', '#899B99', 0.31, 0.23, 0.25, 0.32, 0.32, 0.39);
    structure.mount(group);
    tower.position.y = 0.8;
    tower.castShadow = true;
    group.add(tower);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), accentMat);
    tip.position.y = 1.56;
    group.add(tip);
  } else if (task.id === 'hw-pump') {
    const parts = new ModelParts();
    // The intake basin sits below the coping, with a separate hit target for inspection.
    parts.add('box', '#ABAD9D', -0.78, 0.07, 0.19, 2.61, 0.14, 1.51);
    parts.add('box', '#485653', 0, 0.49, 0, 1.05, 0.78, 0.91);
    parts.add('box', '#E8D9BD', 0, 0.54, 0, 1.08, 0.63, 0.95);
    parts.add('roof', '#587D7A', 0, 1.02, 0, 1.3, 0.34, 1.15);
    parts.add('box', '#365754', 0, 1.18, 0, 1.32, 0.036, 0.039);
    for (const side of [-1, 1]) {
      for (let i = -6; i <= 6; i++) {
        parts.add('box', '#71958D', i * 0.094, 1.022, side * 0.29, 0.018, 0.029, 0.62, side * 0.52);
      }
      parts.add('box', '#32505A', side * 0.33, 0.62, 0, 0.25, 0.28, 0.966);
      parts.add('box', '#EEE6D7', side * 0.33, 0.62, 0, 0.028, 0.28, 0.99);
      parts.add('box', '#A6A18E', side * 0.33, 0.475, 0, 0.28, 0.04, 1.01);
    }
    parts.add('box', '#536459', 0, 0.4, 0.487, 0.27, 0.51, 0.036);
    parts.add('box', '#E5BB5D', 0.078, 0.42, 0.511, 0.038, 0.045, 0.025);
    parts.add('box', '#C2BAA7', 0, 0.165, 0.62, 0.43, 0.08, 0.27);
    for (const x of [-0.73, -1.99]) parts.add('box', '#E6E3D5', x, 0.22, 0.19, 0.12, 0.2, 1.31);
    for (const z of [-0.41, 0.79]) parts.add('box', '#E6E3D5', -1.36, 0.22, z, 1.38, 0.2, 0.12);
    for (const z of [-0.21, 0.08]) {
      parts.add('round', '#568575', -0.76, 0.34, z, 0.122, 0.55, 0.122, 0, 0, Math.PI / 2);
      parts.add('round', '#568575', -1.032, 0.246, z, 0.126, 0.21, 0.126);
      parts.add('round', '#C6AC63', -0.85, 0.34, z, 0.154, 0.05, 0.154, 0, 0, Math.PI / 2);
    }
    // Safety handrail, overflow grate, and access ladder.
    for (const x of [-0.8, -1.18, -1.58, -1.96]) {
      parts.add('round', '#DDAD51', x, 0.46, -0.44, 0.035, 0.31, 0.035);
      parts.add('box', '#466567', x, 0.255, 0.56, 0.028, 0.024, 0.29);
    }
    for (const y of [0.47, 0.61]) parts.add('box', '#E9BA5B', -1.38, y, -0.44, 1.22, 0.025, 0.03);
    for (const z of [0.25, 0.49]) parts.add('round', '#627276', -1.86, 0.36, z, 0.032, 0.39, 0.032);
    for (const y of [0.25, 0.34, 0.43, 0.52]) parts.add('box', '#9BACAE', -1.86, y, 0.37, 0.038, 0.023, 0.26);
    parts.mount(group);
    const texture = makeTexture(256, 256, ctx => {
      const depth = ctx.createRadialGradient(128, 130, 28, 128, 130, 162);
      depth.addColorStop(0, '#257A87');
      depth.addColorStop(1, '#65C0BA');
      ctx.fillStyle = depth;
      ctx.fillRect(0, 0, 256, 256);
      for (let z = 5; z < 256; z += 7) {
        ctx.strokeStyle = z % 3 ? '#BDE8D330' : '#20546442';
        ctx.beginPath();
        for (let x = 0; x <= 256; x += 4) ctx.lineTo(x, z + 2.1 * Math.sin(x / 12 + z * 0.34));
        ctx.stroke();
      }
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(1.19, 1.13),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.24, metalness: 0.12 }));
    water.rotation.x = -Math.PI / 2;
    water.position.set(-1.36, 0.233, 0.19);
    water.receiveShadow = true;
    water.name = 'intake-pool';
    group.add(water);
    plaque(group, 'PUMP', 0, 0.81, 0.489, 0.31);
    plaque(group, 'INTAKE', -1.34, 0.258, 0.853, 0.34);
  } else if (/pump|intake|switchyard|spillway|dam|culvert|fuel/.test(name)) {
    const parts = new ModelParts();
    const roof = name.includes('pump') ? '#B28350' : name.includes('intake') ? '#2D5A58' : '#4A7C7A';
    parts.add('box', '#B5B4AA', 0, 0.41, 0, 1.05, 0.69, 0.78);
    parts.add('roof', roof, 0, 0.84, 0, 1.21, 0.22, 0.95);
    for (let i = -7; i <= 7; i++) for (const sign of [-1, 1]) {
      parts.add('box', '#87A6A0', i * 0.078, 0.85, sign * 0.24, 0.021, 0.032, 0.53, sign * 0.43);
    }
    for (const dx of [-0.36, 0, 0.36]) {
      parts.add('box', '#36464A', dx, 0.36, 0.398, 0.22, 0.55, 0.025);
      parts.add('box', '#E6E0D3', dx - 0.13, 0.36, 0.47, 0.094, 0.62, 0.2);
    }
    parts.mount(group);
  } else if (name.includes('ferry') || name.includes('jetty') || name.includes('breakwater') || name.includes('riverbank')) {
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.1, 0.52), stoneMat);
    deck.position.y = 0.28;
    deck.castShadow = true;
    group.add(deck);
    for (const px of [-0.46, 0, 0.46]) {
      for (const pz of [-0.18, 0.18]) {
        const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.32, 8), darkMat);
        pile.position.set(px, 0.14, pz);
        pile.castShadow = true;
        group.add(pile);
      }
    }
  } else {
    const parts = new ModelParts();
    house(parts, 0, 0.08, 0, name.includes('clinic') ? 1 : 0, 1.42);
    if (name.includes('clinic')) {
      parts.add('box', '#FFFFFF', 0, 0.72, 0.61, 0.42, 0.42, 0.06);
      parts.add('box', '#C7312A', 0, 0.72, 0.65, 0.33, 0.11, 0.03);
      parts.add('box', '#C7312A', 0, 0.72, 0.65, 0.11, 0.33, 0.03);
    }
    parts.mount(group);
  }

  const bounds = new THREE.Box3().setFromObject(group);
  const center = bounds.getCenter(new THREE.Vector3());
  group.userData.focusHeight = center.y;
  group.userData.focusRadius = task.id === 'hw-pump' ? 0.97 : Math.max(0.65, bounds.getSize(new THREE.Vector3()).length() * 0.48);
  group.userData.task = task;
  return group;
}

// Build smooth elevated 3D CatmullRomCurve3 / rounded corner curve from consecutive grid waypoints
function buildElevatedCurve(pts: GridCoord[], altitude: number): THREE.CurvePath<THREE.Vector3> | null {
  if (pts.length < 2) return null;
  // Simplify collinear steps
  const clean: GridCoord[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = clean[clean.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
    if (Math.abs(cross) > 0.01 || dot < 0) clean.push(b);
  }
  clean.push(pts[pts.length - 1]);

  const path = new THREE.CurvePath<THREE.Vector3>();
  const v = clean.map((p) => gridToWorld(p.x, p.y, altitude));

  if (v.length === 2) {
    path.add(new THREE.LineCurve3(v[0], v[1]));
    return path;
  }

  let cursor = v[0];
  for (let i = 1; i < v.length - 1; i++) {
    const prev = v[i - 1];
    const curr = v[i];
    const next = v[i + 1];
    const d1 = prev.distanceTo(curr);
    const d2 = curr.distanceTo(next);
    const r = Math.min(1.65, d1 * 0.48, d2 * 0.48);
    if (r < 0.08) {
      path.add(new THREE.LineCurve3(cursor, curr));
      cursor = curr;
      continue;
    }
    const start = curr.clone().add(prev.clone().sub(curr).normalize().multiplyScalar(r));
    const end = curr.clone().add(next.clone().sub(curr).normalize().multiplyScalar(r));
    if (cursor.distanceTo(start) > 0.01) {
      path.add(new THREE.LineCurve3(cursor, start));
    }
    path.add(new THREE.QuadraticBezierCurve3(start, curr, end));
    cursor = end;
  }
  if (cursor.distanceTo(v[v.length - 1]) > 0.01) {
    path.add(new THREE.LineCurve3(cursor, v[v.length - 1]));
  }
  return path;
}

function splitPlanGridCoords(plan: DronePlan) {
  const transit: GridCoord[] = [];
  const returnLeg: GridCoord[] = [];
  for (const seg of plan.segments) {
    if (seg.kind === 'transit') {
      if (
        !transit.length ||
        Math.hypot(transit[transit.length - 1].x - seg.from.x, transit[transit.length - 1].y - seg.from.y) > 0.01
      ) {
        transit.push(seg.from);
      }
      transit.push(seg.to);
    } else if (seg.kind === 'return') {
      if (
        !returnLeg.length ||
        Math.hypot(
          returnLeg[returnLeg.length - 1].x - seg.from.x,
          returnLeg[returnLeg.length - 1].y - seg.from.y,
        ) > 0.01
      ) {
        returnLeg.push(seg.from);
      }
      returnLeg.push(seg.to);
    }
  }
  return { transit, returnLeg };
}

function getLiveDroneTelemetry3D(plan: DronePlan, t: number) {
  const segment = plan.segments.find(s => t >= s.startSec && t < s.endSec);
  const moving = segment?.kind === 'transit' || segment?.kind === 'return';
  return {
    vx: moving ? segment.to.x - segment.from.x : 0,
    vz: moving ? segment.to.y - segment.from.y : 0,
    activeScanTaskId: segment?.kind === 'scan' ? segment.taskId : null,
    activeHoldRemainingSec: segment?.kind === 'hold' ? segment.endSec - t : 0,
    descent: segment?.kind === 'return' ? 0.72 : 0,
  };
}

function sensorColor(sensor: SensorType, fallback: string): string {
  if (sensor === 'thermal') return PALETTE.action;
  if (sensor === 'lidar') return PALETTE.drones.K03;
  if (sensor === 'relay') return PALETTE.drones.K04;
  return fallback;
}

function sensorCodes(sensors: SensorType[]): string {
  const map: Record<SensorType, string> = { thermal: 'T', optical: 'O', lidar: 'L', relay: 'R' };
  return sensors.map((s) => map[s]).join('·');
}

export interface AirspaceScene3DHandle {
  showOverview: () => void;
  gridToClientPx: (coord: GridCoord) => { x: number; y: number } | null;
}

export interface SceneLayers {
  atmosphere: boolean;
  landscape: boolean;
  labels: boolean;
}

export interface AirspaceScene3DProps {
  layers: SceneLayers;
  className?: string;
  cameraMode: '3d' | 'top';
  onAnchorPositionChange?: (pos: { x: number; y: number } | null) => void;
  onFirstPersonChange?: (active: boolean) => void;
}

const ROTOR_NAMES = ['Front left rotor', 'Rear left rotor', 'Front right rotor', 'Rear right rotor'];

type Inspection =
  | { kind: 'task'; id: string; name: string; part: 'site' | 'pool' }
  | { kind: 'drone'; id: DroneId; name: string; part: 'drone' | number };

interface DroneVisual {
  id: DroneId;
  craft: DroneModel3D;
  haloRing: THREE.Mesh;
  shadowDisc: THREE.Mesh;
  scanCone: THREE.Mesh;
  holdRing: THREE.Mesh;
}

interface AnimatedTube {
  droneId: DroneId;
  mesh: ReturnType<typeof corridor>;
  totalIndices: number;
  isReturn: boolean;
}

export const AirspaceScene3D = forwardRef<AirspaceScene3DHandle, AirspaceScene3DProps>(
  function AirspaceScene3D({ className, cameraMode, layers, onAnchorPositionChange, onFirstPersonChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const [cursor, setCursor] = useState('grab');
    const [inspectionView, setInspectionView] = useState<Inspection | null>(null);
    const [firstPersonView, setFirstPersonView] = useState(false);
    const changeDroneViewRef = useRef<(active: boolean) => void>(() => {});
    const firstPersonCallbackRef = useRef(onFirstPersonChange);
    firstPersonCallbackRef.current = onFirstPersonChange;
    const inspectionActionRef = useRef<() => void>(() => {});
    const inspectionPartRef = useRef<(part: string) => void>(() => {});

    const layersRef = useRef(layers);
    layersRef.current = layers;
    const cameraModeRef = useRef<'3d' | 'top'>(cameraMode);
    const cameraAnimRef = useRef<{
      startMs: number;
      fromPos: THREE.Vector3;
      toPos: THREE.Vector3;
      fromTarget: THREE.Vector3;
      toTarget: THREE.Vector3;
    } | null>(null);

    const onAnchorRef = useRef(onAnchorPositionChange);
    onAnchorRef.current = onAnchorPositionChange;

    const projectFnRef = useRef<(coord: GridCoord, elev?: number) => { x: number; y: number } | null>(
      () => null,
    );
    const triggerCameraModeRef = useRef<(mode: '3d' | 'top') => void>(() => {});

    useImperativeHandle(ref, () => ({
      showOverview: () => inspectionActionRef.current(),
      gridToClientPx(coord: GridCoord) {
        return projectFnRef.current(coord, 1.4);
      },
    }));

    useEffect(() => {
      cameraModeRef.current = cameraMode;
      triggerCameraModeRef.current(cameraMode);
    }, [cameraMode]);

    useEffect(() => {
      const container = containerRef.current;
      const overlay = overlayRef.current;
      if (!container || !overlay) return;

      const reducedMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
      let reducedMotion = reducedMedia.matches;
      const handleMotionChange = (e: MediaQueryListEvent) => {
        reducedMotion = e.matches;
      };
      reducedMedia.addEventListener('change', handleMotionChange);

      // Renderer
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.17;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.touchAction = 'none';
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const sky = new THREE.Color('#D4E6E8');
      const vellum = new THREE.Color(PALETTE.vellum);
      const mist = createValleyMist();
      const fog = new THREE.Fog('#E6EFEE', 140, 320);
      scene.fog = fog;
      scene.add(mist);

      // Camera
      const camera = new THREE.PerspectiveCamera(38, 1.6, 0.12, 420);
      const pilotCamera = new THREE.PerspectiveCamera(62, 1.6, 0.09, 420);

      // OrbitControls
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.minDistance = 16;
      controls.maxDistance = 260;
      controls.minPolarAngle = 0.0001;
      controls.panSpeed = 0.9;

      const getPose = (mode: '3d' | 'top', w: number, h: number) => {
        const aspect = w / Math.max(1, h);
        const top = mode === 'top';
        const pitch = THREE.MathUtils.degToRad(top ? 89.99 : aspect < 0.86 ? 44 : 39);
        const yaw = top ? 0 : THREE.MathUtils.degToRad(aspect < 0.86 ? -88 : -12);
        const direction = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch),
          Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
        const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
        const up = new THREE.Vector3().crossVectors(direction, right);
        const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const safeHeight = Math.max(0.5, 1 - (w < 768 ? 222 : 134) / h);
        const target = new THREE.Vector3(0, 0, 0);
        if (!top) target.addScaledVector(direction.clone().setY(0).normalize(), 2.45);
        // Fit the projected corners including the near rim, which is larger in perspective.
        let distance = 0;
        for (const x of [-18.6, 18.6]) for (const z of [-12.6, 12.6]) {
          for (const y of [-1.82, 1.25]) {
            const corner = new THREE.Vector3(x, y, z).sub(target);
            const fit = Math.max(Math.abs(corner.dot(right)) / (aspect * 0.96), Math.abs(corner.dot(up)) / safeHeight);
            distance = Math.max(distance, corner.dot(direction) + fit / tangent);
          }
        }
        return { pos: target.clone().addScaledVector(direction, distance), target };
      };

      const initialPose = getPose(cameraModeRef.current, container.clientWidth || 1024, container.clientHeight || 768);
      camera.position.copy(initialPose.pos);
      controls.target.copy(initialPose.target);
      controls.update();

      let inspection: Inspection | null = null;
      let firstPerson = false;
      const changeDroneView = (active: boolean) => {
        if (firstPerson === active || (active && inspection?.kind !== 'drone')) return;
        firstPerson = active;
        controls.enabled = !active;
        setFirstPersonView(active);
        firstPersonCallbackRef.current?.(active);
      };
      changeDroneViewRef.current = changeDroneView;
      const previousFocus = new THREE.Vector3();
      const focusDelta = new THREE.Vector3();
      const cameraOffset = new THREE.Vector3();

      const animateCamera = (pos: THREE.Vector3, target: THREE.Vector3) => {
        if (reducedMotion) {
          cameraAnimRef.current = null;
          camera.position.copy(pos);
          controls.target.copy(target);
          controls.update();
          return;
        }
        cameraAnimRef.current = {
          startMs: performance.now(),
          fromPos: camera.position.clone(),
          toPos: pos,
          fromTarget: controls.target.clone(),
          toTarget: target,
        };
      };

      const showOverview = (mode: '3d' | 'top') => {
        const hadInspection = inspection !== null;
        changeDroneView(false);
        inspection = null;
        setInspectionView(null);
        if (hadInspection) missionStore.selectEntity(null);
        const pose = getPose(mode, container.clientWidth, container.clientHeight);
        animateCamera(pose.pos, pose.target);
      };
      triggerCameraModeRef.current = showOverview;
      inspectionActionRef.current = () => showOverview(cameraModeRef.current);

      controls.addEventListener('start', () => {
        cameraAnimRef.current = null;
      });

      const shadows = new CSM({
        camera, parent: scene, cascades: 2, mode: 'uniform', maxFar: 85,
        shadowMapSize: window.innerWidth < 640 ? 1024 : 2048, shadowBias: -0.0005,
        lightDirection: new THREE.Vector3(0.52, -1, -0.46).normalize(),
        lightIntensity: 1.4, lightFar: 350, lightMargin: 45,
      });
      for (const sun of shadows.lights) {
        sun.color.set('#FFFDF6');
        sun.shadow.radius = 3.5;
        sun.shadow.normalBias = 0.022;
      }
      const lightMeshes = (root: THREE.Object3D) => {
        root.traverse(obj => {
          if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial
              && !shadows.shaders.has(obj.material)) shadows.setupMaterial(obj.material);
        });
      };
      const ambient = new THREE.AmbientLight('#DCE4EC', 0.65);
      scene.add(ambient);
      scene.add(new THREE.HemisphereLight('#FFFDF6', '#FFDBAF', 1.02));

      // Matte Studio Floor receiving diorama drop shadow
      const studioFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(240, 240),
        new THREE.ShadowMaterial({ opacity: 0.09 }),
      );
      studioFloor.rotation.x = -Math.PI / 2;
      studioFloor.position.y = -1.82;
      studioFloor.receiveShadow = true;
      scene.add(studioFloor);

      // Shared persistent groups
      const terrainGroup = new THREE.Group();
      const zonesGroup = new THREE.Group();
      const routesGroup = new THREE.Group();
      const tasksGroup = new THREE.Group();
      const depotsGroup = new THREE.Group();
      const dronesGroup = new THREE.Group();
      const conflictGroup = new THREE.Group();
      const previewGroup = new THREE.Group();
      scene.add(
        terrainGroup,
        zonesGroup,
        routesGroup,
        depotsGroup,
        tasksGroup,
        dronesGroup,
        conflictGroup,
        previewGroup,
      );

      // Shared textures
      const waterTex = createWaterFlowTexture();
      const hatchTex = createHatchTexture();
      const shadowDiscTex = createShadowDiscTexture();
      const frame = new THREE.Group();
      const surroundings = new THREE.Group();
      let surroundingScenario = '';
      let updateTraffic: ((dt: number) => void) | undefined;
      terrainGroup.add(frame, surroundings);
      buildFrame(frame);
      lightMeshes(scene);
      let groundHeight = (_x: number, _z: number) => 0;

      // Dynamic water & contour layer containers
      const scenarioReliefGroup = new THREE.Group();
      terrainGroup.add(scenarioReliefGroup);

      // Preview meshes (reticle for add_task, extruded box for block_zone)
      const reticleMesh = new THREE.Mesh(
        new THREE.RingGeometry(0.45, 0.62, 32),
        new THREE.MeshBasicMaterial({ color: PALETTE.action, side: THREE.DoubleSide }),
      );
      reticleMesh.rotation.x = -Math.PI / 2;
      reticleMesh.position.y = 0.08;
      reticleMesh.visible = false;
      previewGroup.add(reticleMesh);

      const zonePreviewBox = new THREE.Mesh(
        new THREE.BoxGeometry(1, NFZ_HEIGHT, 1),
        new THREE.MeshStandardMaterial({
          color: PALETTE.closure,
          transparent: true,
          opacity: 0.2,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      zonePreviewBox.visible = false;
      previewGroup.add(zonePreviewBox);

      const zonePreviewEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(1, NFZ_HEIGHT, 1)),
        new THREE.LineBasicMaterial({ color: PALETTE.closure }),
      );
      zonePreviewBox.add(zonePreviewEdges);

      // Conflict laser beam (created once, updated dynamically; render above drones so separation always reads clearly)
      const laserGeo = new THREE.CylinderGeometry(0.095, 0.095, 1, 10);
      const laserMat = new THREE.MeshBasicMaterial({
        color: PALETTE.drones.K02,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      });
      const laserMesh = new THREE.Mesh(laserGeo, laserMat);
      const laserGlow = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 1, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.29, depthWrite: false, depthTest: false }));
      laserGlow.renderOrder = 34;
      laserMesh.add(laserGlow);
      laserMesh.renderOrder = 35;
      laserMesh.visible = false;
      conflictGroup.add(laserMesh);

      const laserEndA = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), laserMat);
      const laserEndB = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), laserMat);
      laserEndA.renderOrder = 36;
      laserEndB.renderOrder = 36;
      laserEndA.visible = false;
      laserEndB.visible = false;
      conflictGroup.add(laserEndA, laserEndB);

      const conflictDiamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.32),
        new THREE.MeshStandardMaterial({ color: '#FEF3C7', roughness: 0.3, metalness: 0.1 }),
      );
      conflictDiamond.visible = false;
      conflictGroup.add(conflictDiamond);

      // Drone visuals keyed by ID
      const droneVisuals = new Map<DroneId, DroneVisual>();
      const taskModels = new Map<string, THREE.Group>();
      let animatedTubes: AnimatedTube[] = [];
      let lastTerrainKey = '';
      let lastPlanRevision = -1;
      let animStartMs = performance.now();
      let lastTasksKey = '';
      let lastZonesKey = '';
      let lastRoutesKey = '';
      let lastAnchor: { x: number; y: number } | null = null;

      // Floating HTML overlay pools (crisp typography with zero React re-renders)
      const taskLabelEls = new Map<string, HTMLButtonElement>();
      const droneLabelEls = new Map<DroneId, HTMLButtonElement>();
      const dronePinLayout = new Map<HTMLElement, { x: number; y: number; w: number; h: number; offset: number }>();
      let hoveredDronePin: HTMLButtonElement | null = null;
      const caliperPillEl = document.createElement('div');
      caliperPillEl.className =
        'pointer-events-none absolute z-20 hidden -translate-x-1/2 -translate-y-1/2 rounded px-2 py-0.5 font-mono text-[10px] font-semibold text-white shadow-lg whitespace-nowrap tabular-nums';
      overlay.appendChild(caliperPillEl);

      const rebuildScenarioTerrain = (scenario: ScenarioPreset, tasks: MissionTask[]) => {
        disposeContents(scenarioReliefGroup, shadows, [waterTex]);
        disposeContents(depotsGroup, shadows);
        const valley = populateValley(scenarioReliefGroup, scenario, waterTex, tasks);
        groundHeight = valley.elevation;
        if (surroundingScenario !== scenario.id) {
          disposeContents(surroundings, shadows, [waterTex]);
          const roads = buildSurroundings(surroundings, valley.basin, waterTex, valley.elevation);
          updateTraffic = roads.updateTraffic;
          furnishRoads(surroundings, roads);
          lightMeshes(surroundings);
          surroundingScenario = scenario.id;
        }
        lightMeshes(scenarioReliefGroup);
        for (const drone of scenario.drones) {
          const pad = new THREE.Mesh(
            new THREE.CylinderGeometry(0.58, 0.68, 0.07, 4),
            new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.75 }),
          );
          const wp = gridToWorld(drone.depot.x, drone.depot.y, 0.035);
          wp.y += groundHeight(wp.x, wp.z);
          pad.position.copy(wp);
          pad.rotation.y = Math.PI / 4;
          pad.receiveShadow = true;
          depotsGroup.add(pad);

          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.45, 0.56, 24),
            new THREE.MeshBasicMaterial({ color: drone.color, side: THREE.DoubleSide }),
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(wp.x, wp.y + 0.043, wp.z);
          depotsGroup.add(ring);
        }
        lightMeshes(depotsGroup);
      };

      const ensureDroneVisuals = (drones: DroneSpec[]) => {
        for (const drone of drones) {
          if (droneVisuals.has(drone.id)) continue;
          const craft = new DroneModel3D(drone.id, drone.color);
          dronesGroup.add(craft);
          lightMeshes(craft);

          const haloRing = new THREE.Mesh(
            new THREE.RingGeometry(0.75, 0.96, 32),
            new THREE.MeshBasicMaterial({
              color: drone.color,
              transparent: true,
              opacity: 0.82,
              side: THREE.DoubleSide,
            }),
          );
          haloRing.rotation.x = -Math.PI / 2;
          dronesGroup.add(haloRing);

          const shadowDisc = new THREE.Mesh(
            new THREE.PlaneGeometry(2.6, 2.6),
            new THREE.MeshBasicMaterial({ map: shadowDiscTex, transparent: true, depthWrite: false }),
          );
          shadowDisc.rotation.x = -Math.PI / 2;
          shadowDisc.position.y = 0.06;
          dronesGroup.add(shadowDisc);

          const coneGeo = new THREE.ConeGeometry(1.4, 3.2, 24, 1, true);
          const scanCone = new THREE.Mesh(
            coneGeo,
            new THREE.MeshBasicMaterial({
              color: drone.color,
              transparent: true,
              opacity: 0.22,
              side: THREE.DoubleSide,
              depthWrite: false,
            }),
          );
          const sweep = new THREE.Mesh(new THREE.ConeGeometry(1.41, 3.2, 12, 1, true, 0, 0.48),
            new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }));
          scanCone.add(sweep);
          scanCone.visible = false;
          dronesGroup.add(scanCone);

          const holdRing = new THREE.Mesh(
            new THREE.TorusGeometry(1.25, 0.055, 8, 32),
            new THREE.MeshBasicMaterial({ color: PALETTE.action, transparent: true, opacity: 0.85 }),
          );
          holdRing.rotation.x = Math.PI / 2;
          holdRing.visible = false;
          dronesGroup.add(holdRing);

          droneVisuals.set(drone.id, {
            id: drone.id,
            craft,
            haloRing,
            shadowDisc,
            scanCone,
            holdRing,
          });

          // Crisp HTML badge overlay
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className =
            'flight-pin pointer-events-auto absolute left-0 top-0 inline-flex items-center gap-1 rounded bg-[#141517] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-white shadow-[0_3px_10px_rgba(20,21,23,0.22)] hover:text-[#FFE3B8] cursor-pointer whitespace-nowrap touch-manipulation';
          btn.style.display = 'none';
          btn.style.borderBottom = `2px solid ${drone.color}`;
          btn.title = `Inspect ${drone.id} · ${drone.label}`;
          btn.onpointerenter = () => { hoveredDronePin = btn; };
          btn.onpointerdown = () => { hoveredDronePin = btn; };
          const releasePin = () => {
            if (hoveredDronePin === btn) hoveredDronePin = null;
          };
          btn.onpointerleave = releasePin;
          btn.onpointercancel = releasePin;
          btn.innerHTML = `<span>${drone.id}</span><span class="rounded bg-white/15 px-1 text-[8px] font-medium">${sensorCodes(drone.sensors)}</span>`;
          btn.onclick = (e) => {
            e.stopPropagation();
            releasePin();
            if (missionStore.getState().activeTool !== 'inspect') {
              missionStore.setActiveTool('inspect');
              reticleMesh.visible = false;
            }
            inspectDrone(drone);
          };
          overlay.appendChild(btn);
          droneLabelEls.set(drone.id, btn);
        }
      };

      const rebuildZones = (zones: NoFlyZone[]) => {
        disposeContents(zonesGroup, shadows);
        for (const z of zones) {
          if (!z.active) continue;
          const w = z.xMax - z.xMin + 1;
          const d = z.yMax - z.yMin + 1;
          const cx = (z.xMin + z.xMax) / 2 - GRID_HALF_X;
          const cz = (z.yMin + z.yMax) / 2 - GRID_HALF_Z;

          // Hatched base footprint
          const floorTex = hatchTex.clone();
          floorTex.needsUpdate = true;
          floorTex.repeat.set(Math.max(1, w / 3), Math.max(1, d / 3));
          const foot = new THREE.Mesh(
            new THREE.PlaneGeometry(w, d, w * 3, d * 3),
            new THREE.MeshBasicMaterial({ map: floorTex, transparent: true, depthWrite: false }),
          );
          foot.rotation.x = -Math.PI / 2;
          // Conform closure hatching to the stepped relief.
          const floorPos = foot.geometry.attributes.position;
          for (let i = 0; i < floorPos.count; i++) {
            floorPos.setZ(i, groundHeight(cx + floorPos.getX(i), cz - floorPos.getY(i)));
          }
          foot.position.set(cx, 0.055, cz);
          zonesGroup.add(foot);

          // Volumetric crimson translucent block
          const vol = new THREE.Mesh(
            new THREE.BoxGeometry(w, NFZ_HEIGHT, d),
            new THREE.MeshStandardMaterial({
              color: PALETTE.closure,
              transparent: true,
              opacity: 0.19,
              roughness: 0.25,
              depthWrite: false,
              side: THREE.DoubleSide,
            }),
          );
          vol.position.set(cx, NFZ_HEIGHT / 2, cz);
          zonesGroup.add(vol);

          // Crisp glowing rim wireframe
          const edges = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(w, NFZ_HEIGHT, d)),
            new THREE.LineBasicMaterial({ color: PALETTE.closure, transparent: true, opacity: 0.9 }),
          );
          vol.add(edges);
        }
        lightMeshes(zonesGroup);
      };

      const rebuildTasks = (tasks: MissionTask[], scenarioId: ScenarioPreset['id']) => {
        disposeContents(tasksGroup, shadows);
        taskModels.clear();
        const activeIds = new Set(tasks.map((t) => t.id));
        for (const [id, el] of taskLabelEls.entries()) {
          if (!activeIds.has(id)) {
            el.remove();
            taskLabelEls.delete(id);
          }
        }
        for (const task of tasks) {
          const mini = createSiteMiniature(task, findPracticeStop(scenarioId, task.id));
          mini.position.copy(gridToWorld(task.coord.x, task.coord.y, 0));
          if (task.id === 'hw-pump') mini.position.z -= 0.61;
          mini.position.y = groundHeight(mini.position.x, mini.position.z);
          tasksGroup.add(mini);
          taskModels.set(task.id, mini);

          if (!taskLabelEls.has(task.id)) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
              'site-pin pointer-events-auto absolute left-0 top-0 flex flex-col items-center gap-0.5 cursor-pointer group focus:outline-none';
            btn.onclick = (e) => {
              e.stopPropagation();
              if (e.shiftKey && missionStore.getState().tasks.some(item => item.id === task.id)) {
                missionStore.cycleTaskPriority(task.id);
              } else {
                inspectTask(taskModels.get(task.id)?.userData.task ?? task);
              }
            };
            overlay.appendChild(btn);
            taskLabelEls.set(task.id, btn);
          }
        }
        lightMeshes(tasksGroup);
      };

      const focusCenter = (item: Inspection) => {
        if (item.kind === 'task') {
          const model = taskModels.get(item.id);
          if (!model) return null;
          if (item.part === 'pool') return model.position.clone().add(new THREE.Vector3(-1.36, 0.25, 0.19));
          return model.position.clone().add(new THREE.Vector3(0, model.userData.focusHeight, 0));
        }
        const craft = droneVisuals.get(item.id)?.craft;
        if (!craft) return null;
        return item.part === 'drone' ? craft.position.clone() : craft.rotorCenter(item.part);
      };

      const frameInspection = (item: Inspection) => {
        const center = focusCenter(item);
        if (!center) return;
        previousFocus.copy(center);
        const radius = item.kind === 'task'
          ? item.part === 'pool' ? 0.93 : taskModels.get(item.id)?.userData.focusRadius ?? 1
          : item.part === 'drone' ? 1.64 : 0.67;
        const portrait = camera.aspect < 0.86;
        const distance = radius * Math.max(4.7, 3.75 / camera.aspect);
        const offset = cameraOffset.subVectors(camera.position, controls.target);
        const azimuth = Math.atan2(offset.x, offset.z);
        const elevation = item.kind === 'task' && item.part === 'pool' ? 53 : 33;
        const tilt = THREE.MathUtils.degToRad(elevation);
        const direction = new THREE.Vector3(Math.sin(azimuth) * Math.cos(tilt), Math.sin(tilt),
          Math.cos(azimuth) * Math.cos(tilt));
        const target = center.clone();
        if (portrait) target.y -= radius * 0.52;
        controls.minDistance = 0.95;
        animateCamera(center.addScaledVector(direction, distance), target);
      };

      const openInspection = (item: Inspection) => {
        missionStore.selectEntity(item.kind === 'task'
          ? { kind: 'task', id: item.id }
          : { kind: 'drone', id: item.id });
        if (missionStore.getState().activeTool !== 'inspect') return;
        changeDroneView(false);
        inspection = item;
        setInspectionView(item);
        frameInspection(item);
      };

      const inspectTask = (task: MissionTask, part: 'site' | 'pool' = 'site') =>
        openInspection({ kind: 'task', id: task.id, name: task.name, part });

      const inspectDrone = (drone: DroneSpec, part: 'drone' | number = 'drone') =>
        openInspection({ kind: 'drone', id: drone.id, name: drone.id, part });

      inspectionPartRef.current = (part) => {
        if (inspection?.kind === 'task') {
          openInspection({ ...inspection, part: part === 'pool' ? 'pool' : 'site' });
        } else if (inspection?.kind === 'drone') {
          openInspection({ ...inspection, part: part === 'drone' ? 'drone' : Number(part) });
        }
      };

      const rebuildRoutes = (state: MissionStoreState) => {
        disposeContents(routesGroup, shadows);
        animatedTubes = [];

        const activePlan = getActivePlan(state);
        const priorPlan = getPriorPlanForActiveMode(state);
        const diff = getActiveDiff(state);
        const activeZones = state.noFlyZones.filter((z) => z.active);

        // Prior ghost arcs when Before/After active
        if (state.showBeforeAfter && priorPlan) {
          for (const droneId of diff.changedDroneIds) {
            const drone = state.drones.find((d) => d.id === droneId);
            const pPlan = priorPlan.dronePlans[droneId];
            if (!drone || !pPlan || pPlan.waypoints.length < 2) continue;
            const curve = buildElevatedCurve(pPlan.waypoints, DRONE_BASE_ALT[droneId] - 0.55);
            if (!curve) continue;
            const mesh = corridor(curve, drone.color, true);
            mesh.material.opacity = 0.35;
            routesGroup.add(mesh);
          }
        }

        // Active outbound & return spline tubes
        for (const drone of state.drones) {
          const plan = activePlan.dronePlans[drone.id];
          if (!plan || plan.waypoints.length < 2) continue;
          const { transit, returnLeg } = splitPlanGridCoords(plan);
          const alt = DRONE_BASE_ALT[drone.id];

          for (const isReturn of [false, true]) {
            const path = buildElevatedCurve(isReturn ? returnLeg : transit, isReturn ? alt - 0.72 : alt);
            if (!path || path.getLength() < 0.01) continue;
            const mesh = corridor(path, drone.color, isReturn);
            routesGroup.add(mesh);
            animatedTubes.push({ droneId: drone.id, mesh, totalIndices: mesh.geometry.index!.count, isReturn });
          }

          // Dirty tension crimson warning segments crossing newly blocked zones
          if (state.isDirty && activeZones.length > 0) {
            for (let i = 1; i < plan.waypoints.length; i++) {
              const a = plan.waypoints[i - 1];
              const b = plan.waypoints[i];
              if (segmentCrossesActiveZone(a, b, activeZones)) {
                const segCurve = new THREE.LineCurve3(
                  gridToWorld(a.x, a.y, alt + 0.08),
                  gridToWorld(b.x, b.y, alt + 0.08),
                );
                const warn = new THREE.Mesh(
                  new THREE.TubeGeometry(segCurve, 4, 0.145, 6, false),
                  new THREE.MeshBasicMaterial({ color: PALETTE.closure }),
                );
                routesGroup.add(warn);
              }
            }
          }
        }
      };

      // Projection helper
      const tempVec = new THREE.Vector3();
      const projectWorldToContainer = (world: THREE.Vector3) => {
        tempVec.copy(world).project(camera);
        if (tempVec.z < -1 || tempVec.z > 1) return null;
        const rect = container.getBoundingClientRect();
        return {
          x: (tempVec.x * 0.5 + 0.5) * rect.width,
          y: (-tempVec.y * 0.5 + 0.5) * rect.height,
        };
      };

      projectFnRef.current = (coord: GridCoord, elev = 1.4) => {
        const pt = projectWorldToContainer(gridToWorld(coord.x, coord.y, elev));
        if (!pt) return null;
        const rect = container.getBoundingClientRect();
        return { x: rect.left + pt.x, y: rect.top + pt.y };
      };

      // Raycaster for terrain interaction
      const raycaster = new THREE.Raycaster();
      const pointerNdc = new THREE.Vector2();
      const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const hitPt = new THREE.Vector3();

      let dragStartCell: GridCoord | null = null;
      let pointerDownClient: { x: number; y: number } | null = null;
      let zonePreview: { xMin: number; yMin: number; xMax: number; yMax: number } | null = null;

      const getTerrainGridFromEvent = (e: PointerEvent): GridCoord | null => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, camera);
        if (!raycaster.ray.intersectPlane(groundPlane, hitPt)) return null;
        const outside = Math.abs(hitPt.x) > GRID_COLS / 2 || Math.abs(hitPt.z) > GRID_ROWS / 2;
        const tool = missionStore.getState().activeTool;
        if (outside && !dragStartCell && (tool === 'add_task' || tool === 'block_zone')) return null;
        return worldToGridClamped(hitPt.x, hitPt.z);
      };

      const onPointerMove = (e: PointerEvent) => {
        if (firstPerson) return;
        const state = missionStore.getState();
        const cell = getTerrainGridFromEvent(e);
        if (state.activeTool === 'add_task' && cell) {
          reticleMesh.visible = true;
          reticleMesh.position.copy(gridToWorld(cell.x, cell.y, 0.09));
          reticleMesh.position.y += groundHeight(reticleMesh.position.x, reticleMesh.position.z);
          zonePreviewBox.visible = false;
          setCursor('crosshair');
        } else if (state.activeTool === 'block_zone' && cell) {
          reticleMesh.visible = false;
          if (dragStartCell) {
            zonePreview = {
              xMin: Math.min(dragStartCell.x, cell.x),
              xMax: Math.max(dragStartCell.x, cell.x),
              yMin: Math.min(dragStartCell.y, cell.y),
              yMax: Math.max(dragStartCell.y, cell.y),
            };
            const w = zonePreview.xMax - zonePreview.xMin + 1;
            const d = zonePreview.yMax - zonePreview.yMin + 1;
            zonePreviewBox.visible = true;
            zonePreviewBox.scale.set(w, 1, d);
            zonePreviewBox.position.set(
              (zonePreview.xMin + zonePreview.xMax) / 2 - GRID_HALF_X,
              NFZ_HEIGHT / 2,
              (zonePreview.yMin + zonePreview.yMax) / 2 - GRID_HALF_Z,
            );
          }
          setCursor('crosshair');
        } else {
          reticleMesh.visible = false;
          zonePreviewBox.visible = false;
          setCursor(state.activeTool === 'battery' ? 'pointer' : 'grab');
        }
      };

      const onPointerDown = (e: PointerEvent) => {
        if (firstPerson) return;
        pointerDownClient = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
        const state = missionStore.getState();
        if (state.activeTool === 'block_zone' && e.isPrimary && e.button === 0) {
          const cell = getTerrainGridFromEvent(e);
          if (cell) {
            controls.enabled = false;
            dragStartCell = cell;
            zonePreview = { xMin: cell.x, xMax: cell.x, yMin: cell.y, yMax: cell.y };
            zonePreviewBox.visible = true;
            zonePreviewBox.scale.set(1, 1, 1);
            zonePreviewBox.position.copy(gridToWorld(cell.x, cell.y, NFZ_HEIGHT / 2));
          }
        }
      };

      const onPointerUp = (e: PointerEvent) => {
        if (firstPerson || !e.isPrimary) return;
        const state = missionStore.getState();
        if (state.activeTool === 'block_zone' && dragStartCell) {
          controls.enabled = true;
          const end = getTerrainGridFromEvent(e) ?? dragStartCell;
          const dx = Math.abs(end.x - dragStartCell.x);
          const dy = Math.abs(end.y - dragStartCell.y);
          const rect =
            dx < 1 && dy < 1
              ? {
                  xMin: clamp(dragStartCell.x - 2, 0, GRID_COLS - 4),
                  xMax: clamp(dragStartCell.x - 2, 0, GRID_COLS - 4) + 3,
                  yMin: clamp(dragStartCell.y - 1, 0, GRID_ROWS - 3),
                  yMax: clamp(dragStartCell.y - 1, 0, GRID_ROWS - 3) + 2,
                }
              : {
                  xMin: Math.min(dragStartCell.x, end.x),
                  xMax: Math.max(dragStartCell.x, end.x),
                  yMin: Math.min(dragStartCell.y, end.y),
                  yMax: Math.max(dragStartCell.y, end.y),
                };
          dragStartCell = null;
          zonePreview = null;
          zonePreviewBox.visible = false;
          missionStore.addNoFlyZone(rect);
          pointerDownClient = null;
          return;
        }

        const moved = pointerDownClient
          ? Math.hypot(e.clientX - pointerDownClient.x, e.clientY - pointerDownClient.y)
          : 999;
        pointerDownClient = null;
        if (moved > 6 || e.button !== 0) return;

        const cell = getTerrainGridFromEvent(e);
        if (state.activeTool === 'add_task') {
          if (cell) missionStore.addTaskAt(cell);
          return;
        }

        // Match clicks on projected aircraft and conflict markers with their labels.
        if (conflictDiamond.visible && raycaster.intersectObject(conflictDiamond).length) {
          missionStore.selectEntity({ kind: 'conflict', id: conflictDiamond.userData.id });
          return;
        }
        for (const visual of droneVisuals.values()) {
          const hit = raycaster.intersectObject(visual.craft, true)[0];
          if (hit) {
            const drone = state.drones.find(item => item.id === visual.id);
            if (drone) {
              const rotor = inspection?.kind === 'drone' && inspection.id === drone.id
                ? visual.craft.rotorAt(hit) : -1;
              inspectDrone(drone, rotor >= 0 ? rotor : 'drone');
            }
            return;
          }
        }

        if (state.activeTool === 'inspect') {
          const hit = raycaster.intersectObjects(tasksGroup.children, true)[0];
          if (hit) {
            let model: THREE.Object3D | null = hit.object;
            while (model && !model.userData.task) model = model.parent;
            if (model) {
              inspectTask(model.userData.task as MissionTask, hit.object.name === 'intake-pool' ? 'pool' : 'site');
              return;
            }
          }
          // Preserve grid-based picking for small sites when labels are hidden.
          if (cell && !layersRef.current.labels && !inspection) {
            const task = state.tasks.find(item => item.coord.x === cell.x && item.coord.y === cell.y)
              ?? PRACTICE_STOPS[state.scenarioId].find(item => item.coord.x === cell.x && item.coord.y === cell.y);
            if (task) {
              inspectTask(task);
              return;
            }
          }
        }

        // Check zone click
        for (let i = state.noFlyZones.length - 1; i >= 0; i--) {
          const z = state.noFlyZones[i];
          if (cell && z.active && pointInZone(cell, z)) {
            missionStore.selectEntity({ kind: 'zone', id: z.id });
            return;
          }
        }

        missionStore.selectEntity(null);
      };

      renderer.domElement.addEventListener('pointermove', onPointerMove);
      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      renderer.domElement.addEventListener('pointerup', onPointerUp);

      // ResizeObserver (also re-frames camera cleanly when crossing desktop <-> portrait aspect)
      let lastAspect = 0;
      const resize = () => {
        const rect = container.getBoundingClientRect();
        const w = Math.max(1, Math.floor(rect.width));
        const h = Math.max(1, Math.floor(rect.height));
        const nextAspect = w / h;
        camera.aspect = nextAspect;
        camera.updateProjectionMatrix();
        pilotCamera.aspect = nextAspect;
        pilotCamera.fov = nextAspect < 0.86 ? 78 : 62;
        pilotCamera.updateProjectionMatrix();
        shadows.updateFrustums();
        renderer.setSize(w, h, false);
        if (lastAspect === 0 || Math.abs(nextAspect - lastAspect) > 0.1 || (nextAspect < 0.86) !== (lastAspect < 0.86)) {
          cameraAnimRef.current = null;
          lastAspect = nextAspect;
          if (inspection) {
            frameInspection(inspection);
            return;
          }
          const pose = getPose(cameraModeRef.current, w, h);
          camera.position.copy(pose.pos);
          controls.target.copy(pose.target);
          controls.update();
        }
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(container);

      // Keyboard shortcuts
      const handleKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        const isEditable =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          target?.isContentEditable;
        if (e.key === 'Escape') {
          dragStartCell = null;
          zonePreview = null;
          zonePreviewBox.visible = false;
          controls.enabled = true;
          missionStore.setActiveTool('inspect');
          missionStore.selectEntity(null);
        } else if (e.code === 'Space' && !isEditable) {
          e.preventDefault();
          missionStore.setPlaying(!missionStore.getState().playback.isPlaying);
        }
      };
      window.addEventListener('keydown', handleKeyDown);

      // Main 60fps animation loop
      let rafId = 0;
      let lastMs = performance.now();

      const tick = (nowMs: number) => {
        rafId = requestAnimationFrame(tick);
        const dt = clamp((nowMs - lastMs) / 1000, 0, 0.1);
        lastMs = nowMs;

        const state = missionStore.getState();
        if (state.playback.isPlaying) {
          missionStore.tickPlayback(dt);
        }

        // Rebuild dynamic layers only when their signature changes
        const previewStops = PRACTICE_STOPS[state.scenarioId].filter(stop => !state.tasks.some(task => task.id === stop.id));
        const mapSites = [...state.tasks, ...previewStops];
        const terrainKey = state.scenarioId + JSON.stringify(mapSites.map(task => task.coord));
        if (terrainKey !== lastTerrainKey) {
          lastTerrainKey = terrainKey;
          rebuildScenarioTerrain(state.scenario, mapSites);
          ensureDroneVisuals(state.drones);
        }
        if (state.planRevision !== lastPlanRevision) {
          lastPlanRevision = state.planRevision;
          animStartMs = nowMs;
        }
        const zonesKey = JSON.stringify(state.noFlyZones);
        if (zonesKey !== lastZonesKey) {
          lastZonesKey = zonesKey;
          rebuildZones(state.noFlyZones);
        }
        const tasksKey = state.scenarioId + JSON.stringify(mapSites.map((t) => [t.id, t.priority, t.coord, t.requiredSensor, t.name]));
        if (tasksKey !== lastTasksKey) {
          lastTasksKey = tasksKey;
          rebuildTasks(mapSites, state.scenarioId);
        }
        const activePlan = getActivePlan(state);
        const routesKey = `${state.scenarioId}:${state.planRevision}:${state.activeMode}:${state.showBeforeAfter}:${state.isDirty}:${zonesKey}`;
        if (routesKey !== lastRoutesKey) {
          lastRoutesKey = routesKey;
          rebuildRoutes(state);
        }

        if (firstPerson && state.activeTool !== 'inspect') {
          showOverview(cameraModeRef.current);
        } else if (inspection && (state.selectedEntity?.kind !== inspection.kind || state.selectedEntity.id !== inspection.id)) {
          // Keep a new selection (for example a closure) when leaving a close-up.
          changeDroneView(false);
          inspection = null;
          setInspectionView(null);
          const pose = getPose(cameraModeRef.current, container.clientWidth, container.clientHeight);
          animateCamera(pose.pos, pose.target);
        }
        // Keep positions tied to simulation time, including manual scrubbing.
        const t = state.playback.currentTimeSec;
        const tasksById = new Map(state.tasks.map((task) => [task.id, task]));
        const rect = container.getBoundingClientRect();

        const pilotDroneId = firstPerson && inspection?.kind === 'drone' ? inspection.id : null;
        const flightFrames = state.drones.flatMap((drone, index) => {
          const visual = droneVisuals.get(drone.id);
          if (!visual) return [];
          const plan = activePlan.dronePlans[drone.id];
          const pos = getDronePositionAtTime(plan, drone.depot, t);
          const tel = getLiveDroneTelemetry3D(plan, t);
          const bob = reducedMotion ? 0 : Math.sin(nowMs * 0.003 + index * 1.4) * 0.09;
          const steadyAltitude = DRONE_BASE_ALT[drone.id] - tel.descent;
          const droneY = steadyAltitude + bob;
          const worldPos = gridToWorld(pos.x, pos.y, droneY);
          const inspectingDrone = inspection?.kind === 'drone' && inspection.id === drone.id;
          const pilotingDrone = pilotDroneId === drone.id;

          visual.craft.position.copy(worldPos);
          visual.craft.scale.setScalar(rect.width < 520 ? 0.93 : 0.86);
          visual.craft.fly(tel.vx, tel.vz, nowMs / 1000 + index * 0.33, dt, reducedMotion, inspectingDrone && !pilotingDrone);
          visual.craft.visible = !pilotingDrone;
          if (pilotingDrone) visual.craft.mountPilotCamera(pilotCamera, steadyAltitude);
          return [{ drone, visual, pos, tel, bob, droneY, worldPos, inspectingDrone, pilotingDrone }];
        });

        if (inspection?.kind === 'drone') {
          const center = focusCenter(inspection);
          if (center) {
            focusDelta.subVectors(center, previousFocus);
            previousFocus.copy(center);
            controls.target.add(focusDelta);
            camera.position.add(focusDelta);
            const anim = cameraAnimRef.current;
            if (anim) {
              anim.fromPos.add(focusDelta);
              anim.toPos.add(focusDelta);
              anim.fromTarget.add(focusDelta);
              anim.toTarget.add(focusDelta);
            }
          }
        }
        controls.minDistance = inspection ? 0.95 : 16;
        routesGroup.visible = inspection === null;

        // Smooth camera mode easing
        // Keep low orbits above the ridges. The tabletop can be viewed nearer to edge-on.
        controls.maxPolarAngle = inspection ? THREE.MathUtils.degToRad(82) : layersRef.current.landscape ? THREE.MathUtils.degToRad(60) : Math.PI / 2.15;
        if (cameraAnimRef.current) {
          const anim = cameraAnimRef.current;
          const raw = clamp((nowMs - anim.startMs) / 600, 0, 1);
          const ease = raw === 1 ? 1 : 1 - (1 + 8 * raw) * Math.exp(-8 * raw);
          camera.position.lerpVectors(anim.fromPos, anim.toPos, ease);
          controls.target.lerpVectors(anim.fromTarget, anim.toTarget, ease);
          if (raw >= 1) cameraAnimRef.current = null;
        }
        controls.update();

        camera.updateMatrixWorld();
        const renderCamera = firstPerson ? pilotCamera : camera;
        const distance = firstPerson ? 13 : camera.position.distanceTo(controls.target);
        const { landscape, atmosphere } = layersRef.current;
        const labels = layersRef.current.labels && !firstPerson;
        surroundings.visible = landscape;
        if (landscape && !reducedMotion) updateTraffic?.(dt);
        frame.visible = studioFloor.visible = !landscape;
        scene.background = landscape ? sky : vellum;
        mist.visible = atmosphere && landscape;
        if (mist.visible && !reducedMotion) {
          mist.position.x = Math.sin(nowMs * 0.00012) * 2.3;
          mist.position.z = Math.cos(nowMs * 0.000095) * 1.4;
        }
        fog.near = distance + (atmosphere ? 2 : 42);
        fog.far = distance + (atmosphere ? 36 : 108);
        ambient.intensity = atmosphere ? 0.62 : 0.85;
        for (const sun of shadows.lights) {
          sun.color.set(atmosphere ? '#FFEACA' : '#FFFDF6');
          sun.intensity = atmosphere ? 1.78 : 1.4;
        }
        const range = Math.ceil((distance + 32) / 5) * 5;
        if (range !== shadows.maxFar || shadows.camera !== renderCamera) {
          shadows.camera = renderCamera;
          shadows.maxFar = range;
          shadows.updateFrustums();
        }
        shadows.update();

        // Ambient water flow shimmer
        if (!reducedMotion) {
          waterTex.offset.y -= dt * (state.scenarioId === 'dambreach' ? 0.02 : 0.14);
          waterTex.offset.x += dt * (state.scenarioId === 'dambreach' ? 0.14 : 0.01);
        }

        // Staggered 650 ms route draw animation (only changed drones)
        const diff = getActiveDiff(state);
        const elapsedMs = reducedMotion ? Infinity : nowMs - animStartMs;
        for (const tube of animatedTubes) {
          const idx = diff.changedDroneIds.indexOf(tube.droneId);
          let prog = 1;
          if (!reducedMotion && idx !== -1) {
            const delay = idx * ROUTE_ANIM_STAGGER_MS;
            if (elapsedMs <= delay) prog = 0;
            else if (elapsedMs < delay + ROUTE_ANIM_DURATION_MS) {
              const t = (elapsedMs - delay) / ROUTE_ANIM_DURATION_MS;
              prog = 1 - Math.pow(1 - t, 3);
            }
          }
          const drawP = tube.isReturn ? clamp((prog - 0.25) / 0.75, 0, 1) : prog;
          tube.mesh.geometry.setDrawRange(0, Math.floor(tube.totalIndices * drawP / 3) * 3);
          if (!tube.isReturn) {
            const glow = tube.mesh.children[0] as THREE.Mesh;
            glow.geometry.setDrawRange(0, Math.floor(glow.geometry.index!.count * drawP / 3) * 3);
            if (!reducedMotion) tube.mesh.material.map!.offset.x -= dt * 0.46;
          }
        }

        const batteryTray = state.activeTool === 'battery'
          ? document.getElementById('fleet-charge-panel')?.getBoundingClientRect()
          : null;
        const occupied: { x: number; y: number; w: number; h: number }[] = [];
        const heldPin = labels ? hoveredDronePin : null;
        const heldBounds = heldPin ? dronePinLayout.get(heldPin) : undefined;
        if (heldBounds) occupied.push(heldBounds);

        const placePin = (el: HTMLElement, x: number, y: number, above: boolean) => {
          if (el === heldPin && heldBounds) return;
          const w = el.offsetWidth, h = el.offsetHeight;
          const cx = clamp(x, w / 2 + 4, rect.width - w / 2 - 4);
          const trayTop = batteryTray ? batteryTray.top - rect.top - h / 2 - 4 : Infinity;
          const overTray = !above && batteryTray && y > trayTop
            && rect.left + cx + w / 2 > batteryTray.left && rect.left + cx - w / 2 < batteryTray.right;
          const baseY = above ? y - h / 2 : overTray ? trayTop : y;
          const slideDirection = above || overTray ? -1 : 1;
          const collisionAt = (py: number, margin = 0) =>
            occupied.find(p => Math.abs(p.x - cx) < (p.w + w) / 2 + 2 + margin
              && Math.abs(p.y - py) < (p.h + h) / 2 + 1 + margin);

          // Keep a displaced aircraft badge in place until there is room to move it back.
          const previousOffset = dronePinLayout.get(el)?.offset ?? 0;
          let cy = baseY;
          if (previousOffset * slideDirection > 0 && collisionAt(baseY, 6) && !collisionAt(baseY + previousOffset)) {
            cy += previousOffset;
          }
          for (let step = 0; step < 6; step++) {
            const hit = collisionAt(cy);
            if (!hit) break;
            cy = hit.y + slideDirection * ((hit.h + h) / 2 + 2);
          }
          const bounds = { x: cx, y: cy, w, h, offset: cy - baseY };
          occupied.push(bounds);
          if (!above) dronePinLayout.set(el, bounds);
          el.style.transform = `translate3d(${Math.round(cx - w / 2)}px, ${Math.round(cy - h / 2)}px, 0)`;
        };

        for (const { drone, visual, pos, tel, bob, droneY, worldPos, inspectingDrone, pilotingDrone } of flightFrames) {
          visual.haloRing.visible = !inspectingDrone;
          visual.haloRing.position.set(worldPos.x, droneY - 0.72, worldPos.z);
          visual.shadowDisc.position.set(worldPos.x, groundHeight(worldPos.x, worldPos.z) + 0.04, worldPos.z);
          visual.shadowDisc.scale.setScalar(1 + bob * 0.35);

          // Sensor scan cone when hovering over a task
          if (tel.activeScanTaskId && !pilotingDrone) {
            const stask = tasksById.get(tel.activeScanTaskId);
            const c = stask ? sensorColor(stask.requiredSensor, drone.color) : drone.color;
            const cmat = visual.scanCone.material as THREE.MeshBasicMaterial;
            cmat.color.set(c);
            cmat.opacity = reducedMotion ? 0.22 : 0.16 + Math.sin(nowMs * 0.009) * 0.08;
            visual.scanCone.visible = true;
            const height = droneY - 0.24;
            visual.scanCone.position.set(worldPos.x, height / 2, worldPos.z);
            visual.scanCone.scale.y = height / 3.2;
            const sweep = visual.scanCone.children[0] as THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
            sweep.material.color.set(c);
            visual.scanCone.rotation.y = reducedMotion ? 0 : nowMs * 0.0025;
          } else {
            visual.scanCone.visible = false;
          }

          // Hold orbit ring
          if (tel.activeHoldRemainingSec > 0.05 && !pilotingDrone) {
            visual.holdRing.visible = true;
            visual.holdRing.position.set(worldPos.x, droneY - 0.65, worldPos.z);
            visual.holdRing.scale.setScalar(1 + (reducedMotion ? 0 : Math.sin(nowMs * 0.008) * 0.08));
          } else {
            visual.holdRing.visible = false;
          }

          const isCompactView = rect.width < 520;
          // Update projected HTML drone badge (offset cleanly below halo; compact ID-only chip on phones)
          const labelEl = droneLabelEls.get(drone.id);
          if (labelEl) {
            // The model may bob, but the clickable badge follows the flight path.
            const proj = projectWorldToContainer(gridToWorld(pos.x, pos.y, droneY - bob));
            if (labels && !inspectingDrone && proj && proj.x > -40 && proj.x < rect.width + 40 && proj.y > -20 && proj.y < rect.height + 20) {
              labelEl.style.display = 'inline-flex';
              const sensorSpan = labelEl.querySelectorAll('span')[1];
              if (sensorSpan) (sensorSpan as HTMLElement).style.display = isCompactView ? 'none' : 'inline';
              labelEl.style.fontSize = isCompactView ? '8px' : '9.5px';
              placePin(labelEl, proj.x, proj.y + (isCompactView ? 21 : 37), false);
              occupied.push({ x: proj.x, y: proj.y, w: isCompactView ? 26 : 62, h: isCompactView ? 18 : 38 });
            } else {
              labelEl.style.display = 'none';
              dronePinLayout.delete(labelEl);
              if (hoveredDronePin === labelEl) hoveredDronePin = null;
            }
          }
        }

        // Update floating task pins & Before/After delta pills
        const completedIds = getCompletedTaskIdsAtTime(activePlan, t);
        const unassignedSet = new Set(activePlan.unassigned.map((u) => u.taskId));
        const diffByTask = new Map(diff.rows.map((r) => [r.taskId, r]));
        const selectedTaskId = state.selectedEntity?.kind === 'task' ? state.selectedEntity.id : null;
        const priorPlan = getPriorPlanForActiveMode(state);

        for (const task of mapSites) {
          const el = taskLabelEls.get(task.id);
          if (!el) continue;
          const proj = projectWorldToContainer(gridToWorld(task.coord.x, task.coord.y, 1.35));
          if (!labels || (inspection?.kind === 'task' && inspection.id === task.id) || !proj || proj.x < -60 || proj.x > rect.width + 60 || proj.y < -40 || proj.y > rect.height + 40) {
            el.style.display = 'none';
            continue;
          }
          const isCompactTask = rect.width < 520;
          el.style.display = 'flex';
          const row = diffByTask.get(task.id);
          const isDone = completedIds.has(task.id);
          const isMissed = unassignedSet.has(task.id);
          const isSel = selectedTaskId === task.id;
          const arrival = activePlan.taskArrivalMap[task.id]?.arrivalSec ?? null;
          const isPractice = !tasksById.has(task.id);
          const isP1 = task.priority === 'P1';
          const deltaText =
            state.showBeforeAfter && priorPlan && row && (row.status === 'handoff' || row.status === 'shifted')
              ? formatSignedDelta(row.deltaSec)
              : '';
          const addedBadge =
            state.showBeforeAfter && priorPlan && row?.status === 'added' && row.afterArrivalSec !== null
              ? formatClockMMSS(row.afterArrivalSec)
              : '';

          const dotBg = isPractice ? '#E2F2EA' : isP1 ? '#F9662C' : '#FFFFFF';
          const dotBorder = isSel ? '#141517' : isP1 ? '#FFFFFF' : task.priority === 'P2' ? '#141517' : '#6B6860';
          const dotFg = isPractice ? '#216352' : isP1 ? '#FFFFFF' : '#141517';
          const nextKey = `${task.name}|${isPractice}|${isCompactTask}|${isSel}|${isDone}|${isMissed}|${task.priority}|${addedBadge}|${deltaText}|${arrival ?? ''}`;
          if (el.dataset.k !== nextKey) {
            el.dataset.k = nextKey;
            el.title = isPractice ? 'Optional practice stop' : '';
            el.innerHTML =
              (addedBadge
                ? `<span class="rounded bg-[#F9662C] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white shadow">${addedBadge}</span>`
                : deltaText
                  ? `<span class="rounded bg-[#141517] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white shadow">${deltaText}</span>`
                  : '') +
              `<span class="site-glass inline-flex items-center gap-1 rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/94 ${isCompactTask ? 'px-1 py-0.5 text-[8.5px]' : 'px-1.5 py-0.5 text-[10px]'} font-semibold text-[#141517] shadow-sm backdrop-blur-sm whitespace-nowrap">` +
              `<span class="inline-flex ${isCompactTask ? 'size-3.5 text-[7.5px]' : 'size-4 text-[8.5px]'} items-center justify-center rounded-full font-mono font-bold" style="background:${dotBg};border:1.5px solid ${dotBorder};color:${dotFg}">${isPractice ? '+' : task.priority}</span>` +
              `<span class="site-name"></span>` +
              (isDone ? `<span class="size-2 rounded-full bg-[#00776B]" title="Completed"></span>` : '') +
              (isMissed ? `<span class="size-2 rounded-full bg-[#D92D20]" title="Unassigned"></span>` : '') +
              `</span>`;
            el.querySelector('.site-name')!.textContent = task.name;
          }
          placePin(el, proj.x, proj.y, true);
        }

        // Deconfliction 3D mid-air separation laser & caliper pill
        const activeConflict =
          activePlan.conflicts.find(
            (c) =>
              (state.selectedEntity?.kind === 'conflict' && state.selectedEntity.id === c.id) ||
              Math.abs(t - c.timeSec) <= 20,
          ) ?? null;

        if (activeConflict && !firstPerson) {
          const dA = state.drones.find((d) => d.id === activeConflict.droneA)!;
          const dB = state.drones.find((d) => d.id === activeConflict.droneB)!;
          const pA = getDronePositionAtTime(activePlan.dronePlans[dA.id], dA.depot, t);
          const pB = getDronePositionAtTime(activePlan.dronePlans[dB.id], dB.depot, t);
          const distM = Math.hypot(pA.x - pB.x, pA.y - pB.y) * CELL_SIZE_M;
          const isClear = distM >= MIN_SEPARATION_M - 0.05;
          const color = isClear ? PALETTE.drones.K02 : PALETTE.closure;

          const vA = droneVisuals.get(dA.id)!.craft.position;
          const vB = droneVisuals.get(dB.id)!.craft.position;
          const mid = vA.clone().add(vB).multiplyScalar(0.5);
          const len = Math.max(0.05, vA.distanceTo(vB));

          laserMat.color.set(color);
          laserGlow.material.color.set(color);
          laserMesh.visible = true;
          laserMesh.position.copy(mid);
          laserMesh.scale.set(1, len, 1);
          laserMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vB.clone().sub(vA).normalize());
          laserEndA.visible = true;
          laserEndA.position.copy(vA);
          laserEndB.visible = true;
          laserEndB.position.copy(vB);

          conflictDiamond.visible = true;
          conflictDiamond.userData.id = activeConflict.id;
          conflictDiamond.position.copy(gridToWorld(activeConflict.coord.x, activeConflict.coord.y, 1.8));
          conflictDiamond.rotation.y = reducedMotion ? 0 : nowMs * 0.002;

          const mp = projectWorldToContainer(mid);
          if (mp) {
            caliperPillEl.style.display = 'block';
            caliperPillEl.style.left = `${Math.round(clamp(mp.x - 50, 60, rect.width - 60))}px`;
            caliperPillEl.style.top = `${Math.round(mp.y - 54)}px`;
            caliperPillEl.style.background = isClear ? PALETTE.ink : PALETTE.closure;
            caliperPillEl.textContent = `${distM.toFixed(1)} m ${isClear ? 'CLEAR' : 'BREACH'}`;
          } else {
            caliperPillEl.style.display = 'none';
          }
        } else {
          laserMesh.visible = false;
          laserEndA.visible = false;
          laserEndB.visible = false;
          conflictDiamond.visible = false;
          caliperPillEl.style.display = 'none';
        }

        // Anchor projection for MapInspector
        const cb = onAnchorRef.current;
        if (cb) {
          const sel = state.selectedEntity;
          let next: { x: number; y: number } | null = null;
          if (sel?.kind === 'task') {
            const task = mapSites.find((item) => item.id === sel.id);
            if (task) next = projectFnRef.current(task.coord, 1.45);
          } else if (sel?.kind === 'drone') {
            const dr = state.drones.find((item) => item.id === sel.id);
            if (dr) {
              const p = getDronePositionAtTime(activePlan.dronePlans[dr.id], dr.depot, t);
              next = projectFnRef.current(p, DRONE_BASE_ALT[dr.id]);
            }
          } else if (sel?.kind === 'conflict') {
            const cf = activePlan.conflicts.find((item) => item.id === sel.id);
            if (cf) next = projectFnRef.current(cf.coord, 2.2);
          } else if (sel?.kind === 'zone') {
            const zn = state.noFlyZones.find((item) => item.id === sel.id);
            if (zn) next = projectFnRef.current({ x: (zn.xMin + zn.xMax) / 2, y: (zn.yMin + zn.yMax) / 2 }, 2.6);
          }
          if (inspection) {
            // Leave the center of the canvas clear for the inspected model.
            next = { x: rect.right - 318, y: rect.top + rect.height * 0.24 };
          }
          if (
            (next === null && lastAnchor !== null) ||
            (next !== null &&
              (lastAnchor === null || Math.abs(next.x - lastAnchor.x) > 1 || Math.abs(next.y - lastAnchor.y) > 1))
          ) {
            lastAnchor = next ? { x: Math.round(next.x), y: Math.round(next.y) } : null;
            cb(lastAnchor);
          }
        }

        renderer.render(scene, renderCamera);
      };

      rafId = requestAnimationFrame(tick);

      return () => {
        cancelAnimationFrame(rafId);
        shadows.dispose();
        shadows.remove();
        for (const sun of shadows.lights) sun.shadow.dispose();
        disposeContents(scene, shadows, [waterTex, shadowDiscTex]);
        ro.disconnect();
        controls.dispose();
        window.removeEventListener('keydown', handleKeyDown);
        mediaListenerCleanup();
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        renderer.domElement.removeEventListener('pointerup', onPointerUp);
        waterTex.dispose();
        hatchTex.dispose();
        shadowDiscTex.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
        overlay.innerHTML = '';
      };

      function mediaListenerCleanup() {
        reducedMedia.removeEventListener('change', handleMotionChange);
      }
    }, []);

    return (
      <div
        ref={containerRef}
        className={`relief-table relative h-full w-full overflow-hidden bg-[#F6F5F0] select-none ${className ?? ''}`}
        style={{ cursor: firstPersonView ? 'default' : cursor }}
      >
        <div
          ref={overlayRef}
          className="pointer-events-none absolute inset-0 z-[5] overflow-hidden"
          aria-hidden={false}
        />
        {inspectionView && (
          <div
            role="group"
            aria-label="Close-up controls"
            className="fixed left-2.5 top-[172px] z-10 flex max-w-[calc(100vw-20px)] flex-wrap items-center gap-1.5 rounded-2xl border border-[#DCD8CC] bg-[#F6F5F0]/95 p-1 pr-2.5 text-[11px] font-semibold text-[#141517] shadow-md md:top-[94px]"
          >
            <button
              type="button"
              onClick={() => inspectionActionRef.current()}
              className="inline-flex min-h-7 items-center gap-1 rounded-full bg-white px-2 ring-1 ring-[#DCD8CC] hover:bg-[#EAE8E0]"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Back to map
            </button>
            {firstPersonView ? (
              <span className="min-h-7 px-1 leading-7">{inspectionView.name} nose camera</span>
            ) : (inspectionView.kind === 'drone' || inspectionView.id === 'hw-pump') ? (
              <select
                aria-label={inspectionView.kind === 'drone' ? 'Drone part' : 'Pump house part'}
                className="min-h-7 max-w-[150px] rounded-full bg-transparent pl-1 pr-2"
                value={inspectionView.part}
                onChange={(event) => inspectionPartRef.current(event.target.value)}
              >
                {inspectionView.kind === 'drone' ? (
                  <>
                    <option value="drone">{inspectionView.name} aircraft</option>
                    {ROTOR_NAMES.map((name, index) => <option key={name} value={index}>{name}</option>)}
                  </>
                ) : (
                  <>
                    <option value="site">Pump house</option>
                    <option value="pool">Intake pool</option>
                  </>
                )}
              </select>
            ) : (
              <span className="max-w-[165px] truncate">{inspectionView.name}</span>
            )}
            {inspectionView.kind === 'drone' && (
              <div role="group" aria-label="Drone camera" className="flex gap-0.5 rounded-full bg-[#E9E7DF] p-0.5">
                {(['Third person', 'First person'] as const).map((label, index) => {
                  const active = firstPersonView === Boolean(index);
                  return (
                    <button
                      type="button"
                      key={label}
                      aria-pressed={active}
                      onClick={() => changeDroneViewRef.current(Boolean(index))}
                      className={`min-h-7 rounded-full px-2 ${active ? 'bg-[#141517] text-white' : 'hover:bg-white'}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {firstPersonView && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5] grid place-items-center">
            <div className="size-4 rounded-full border border-white/85 shadow-[0_0_2px_#141517]" />
          </div>
        )}
      </div>
    );
  },
);
