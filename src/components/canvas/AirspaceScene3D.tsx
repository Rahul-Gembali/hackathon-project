import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import droneImgUrl from '../../assets/kestrel-drone.png';
import {
  CELL_SIZE_M,
  GRID_COLS,
  GRID_ROWS,
  MIN_SEPARATION_M,
  PALETTE,
  SCAN_DWELL_SEC,
} from '../../config/constants';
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
const DRONE_ASPECT = 1752 / 897;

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

// Smart corner flood-fill cutout so any solid white backdrop around the uploaded drone becomes cleanly transparent
function loadDroneCutoutTexture(onReady: (tex: THREE.CanvasTexture) => void): () => void {
  let cancelled = false;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (cancelled) return;
    const maxW = 1024;
    const scale = img.width > maxW ? maxW / img.width : 1;
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    // Check if corners are opaque near-white before flood-filling
    const isCornerWhite = (x: number, y: number) => {
      const idx = (y * w + x) * 4;
      return d[idx + 3] > 210 && d[idx] > 235 && d[idx + 1] > 235 && d[idx + 2] > 235;
    };

    if (
      isCornerWhite(0, 0) ||
      isCornerWhite(w - 1, 0) ||
      isCornerWhite(0, h - 1) ||
      isCornerWhite(w - 1, h - 1)
    ) {
      const visited = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      let qHead = 0;
      let qTail = 0;

      const isBgCandidate = (p: number) => {
        const i = p * 4;
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const a = d[i + 3];
        if (a < 20) return true;
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        return maxC > 224 && minC > 216 && maxC - minC < 26;
      };

      const push = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const p = y * w + x;
        if (visited[p] || !isBgCandidate(p)) return;
        visited[p] = 1;
        queue[qTail++] = p;
      };

      for (let x = 0; x < w; x++) {
        push(x, 0);
        push(x, h - 1);
      }
      for (let y = 0; y < h; y++) {
        push(0, y);
        push(w - 1, y);
      }

      while (qHead < qTail) {
        const p = queue[qHead++];
        d[p * 4 + 3] = 0;
        const x = p % w;
        const y = (p - x) / w;
        if (x > 0) push(x - 1, y);
        if (x < w - 1) push(x + 1, y);
        if (y > 0) push(x, y - 1);
        if (y < h - 1) push(x, y + 1);
      }

      // Soften 1px anti-aliased fringe along newly cleared pixels
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const p = y * w + x;
          if (visited[p]) continue;
          const i = p * 4;
          const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
          if (lum > 215 && d[i + 3] > 0) {
            const touchesClear =
              visited[p - 1] || visited[p + 1] || visited[p - w] || visited[p + w];
            if (touchesClear) {
              d[i + 3] = Math.round(d[i + 3] * clamp((250 - lum) / 35, 0.08, 0.85));
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    onReady(tex);
  };
  img.src = droneImgUrl;
  return () => {
    cancelled = true;
  };
}

// Create etched Swiss drafting surface texture for the 36 × 24 terrain slab top face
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
  ctx.fillStyle = PALETTE.vellum;
  ctx.fillRect(0, 0, cw, ch);

  // Subtle paper grain speckle
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.fillStyle = 'rgba(20, 21, 23, 0.025)';
  for (let i = 0; i < 4200; i++) {
    const px = rand() * cw;
    const py = rand() * ch;
    ctx.fillRect(px, py, 2, 2);
  }

  // Minor 100 m etched grid lines
  ctx.strokeStyle = 'rgba(220, 216, 204, 0.65)';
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

  // Etched 1 km scale bar at bottom-left corner of slab
  const barW = 10 * sx;
  const barX = 48;
  const barY = ch - 72;
  const segW = barW / 4;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? PALETTE.ink : '#FFFFFF';
    ctx.fillRect(barX + i * segW, barY, segW, 10);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 2;
    ctx.strokeRect(barX + i * segW, barY, segW, 10);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = PALETTE.ink;
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.fillText('1 km', barX + barW + 14, barY + 5);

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
function createWaterFlowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#89C5D7';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  for (let i = 0; i < 28; i++) {
    const x = ((i * 47) % size);
    const y = ((i * 83) % size);
    const len = 24 + (i % 4) * 14;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 4, y + len);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(110, 175, 198, 0.38)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 16; i++) {
    const x = ((i * 61 + 19) % size);
    const y = ((i * 53 + 11) % size);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 3, y + 32);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.2, 1.8);
  return tex;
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

// Smooth organic Three.js Shape from grid polygon (mapped x -> x, y -> -z so rotateX(-PI/2) aligns with worldXZ)
function buildSmoothRiverShape(poly: GridCoord[], expand = 0): THREE.Shape {
  const raw = poly.map((pt) => new THREE.Vector2(pt.x - GRID_HALF_X, -(pt.y - GRID_HALF_Z)));
  let cx = 0;
  let cy = 0;
  for (const p of raw) {
    cx += p.x;
    cy += p.y;
  }
  cx /= raw.length;
  cy /= raw.length;

  const pts = expand
    ? raw.map((p) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const len = Math.hypot(dx, dy) || 1;
        return new THREE.Vector2(p.x + (dx / len) * expand, p.y + (dy / len) * expand);
      })
    : raw;

  const shape = new THREE.Shape();
  const last = pts[pts.length - 1];
  const firstMid = last.clone().add(pts[0]).multiplyScalar(0.5);
  shape.moveTo(firstMid.x, firstMid.y);
  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const mid = curr.clone().add(next).multiplyScalar(0.5);
    shape.quadraticCurveTo(curr.x, curr.y, mid.x, mid.y);
  }
  shape.closePath();
  return shape;
}

// Build miniature architectural building/structure mesh for a task site
function createSiteMiniature(task: MissionTask): THREE.Group {
  const group = new THREE.Group();
  const name = task.name.toLowerCase();
  const whiteMat = new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.72, metalness: 0.04 });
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

  if (task.requiredSensor === 'relay' || name.includes('mast') || name.includes('beacon')) {
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.22, 1.45, 4), darkMat);
    tower.position.y = 0.8;
    tower.castShadow = true;
    group.add(tower);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), accentMat);
    tip.position.y = 1.56;
    group.add(tip);
  } else if (name.includes('spillway') || name.includes('dam') || name.includes('culvert')) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.55, 0.45), stoneMat);
    wall.position.y = 0.35;
    wall.castShadow = true;
    wall.receiveShadow = true;
    group.add(wall);
    for (const bx of [-0.36, 0, 0.36]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.62, 0.64), whiteMat);
      fin.position.set(bx, 0.38, 0.04);
      fin.castShadow = true;
      group.add(fin);
    }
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
    // Crisp multi-block architectural model (school, clinic, pump house, etc.)
    const mainH = name.includes('clinic') ? 0.72 : name.includes('school') ? 0.56 : 0.6;
    const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.76, mainH, 0.56), whiteMat);
    b1.position.set(-0.08, 0.08 + mainH / 2, 0);
    b1.castShadow = true;
    b1.receiveShadow = true;
    group.add(b1);

    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.36, mainH * 0.62, 0.42), stoneMat);
    wing.position.set(0.32, 0.08 + (mainH * 0.62) / 2, 0.14);
    wing.castShadow = true;
    group.add(wing);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.06, 0.62), accentMat);
    roof.position.set(-0.08, 0.11 + mainH, 0);
    roof.castShadow = true;
    group.add(roof);
  }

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
    if (Math.abs(cross) > 0.01) clean.push(b);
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
    const r = Math.min(0.65, d1 * 0.42, d2 * 0.42);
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

function getLiveDroneTelemetry3D(plan: DronePlan, drone: DroneSpec, t: number) {
  let distanceCells = 0;
  let scansDone = 0;
  let activeHoldRemainingSec = 0;
  let activeHoldTotalSec = 0;
  let activeScanTaskId: string | null = null;
  let vx = 0;
  let vz = 0;

  for (const seg of plan.segments) {
    if (t <= seg.startSec) break;
    const dt = Math.max(0.001, seg.endSec - seg.startSec);
    const frac = clamp((t - seg.startSec) / dt, 0, 1);
    if (seg.kind === 'transit' || seg.kind === 'return') {
      distanceCells += Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y) * frac;
      if (t >= seg.startSec && t < seg.endSec) {
        vx = (seg.to.x - seg.from.x) / dt;
        vz = (seg.to.y - seg.from.y) / dt;
      }
    } else if (seg.kind === 'scan') {
      scansDone += frac;
      if (t >= seg.startSec && t < seg.endSec && seg.taskId) {
        activeScanTaskId = seg.taskId;
      }
    } else if (seg.kind === 'hold' && t >= seg.startSec && t < seg.endSec) {
      activeHoldRemainingSec = Math.max(0, seg.endSec - t);
      activeHoldTotalSec = Math.max(plan.holdSec, seg.endSec - seg.startSec);
    }
  }

  const distKm = (distanceCells * CELL_SIZE_M) / 1000;
  const whUsed = distKm * drone.burnWhPerKm + scansDone * drone.scanWh;
  const remainingPct = clamp(drone.initialChargePct - (whUsed / drone.batteryWh) * 100, 0, 100);
  return { remainingPct, activeHoldRemainingSec, activeHoldTotalSec, activeScanTaskId, vx, vz };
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
  gridToClientPx: (coord: GridCoord) => { x: number; y: number } | null;
}

export interface AirspaceScene3DProps {
  className?: string;
  cameraMode: '3d' | 'top';
  onAnchorPositionChange?: (pos: { x: number; y: number } | null) => void;
}

interface DroneVisual {
  id: DroneId;
  sprite: THREE.Sprite;
  haloRing: THREE.Mesh;
  shadowDisc: THREE.Mesh;
  scanCone: THREE.Mesh;
  holdRing: THREE.Mesh;
  lastFacingX: number;
  baseMat: THREE.SpriteMaterial;
}

interface AnimatedTube {
  droneId: DroneId;
  mesh: THREE.Mesh;
  totalIndices: number;
  isReturn: boolean;
}

export const AirspaceScene3D = forwardRef<AirspaceScene3DHandle, AirspaceScene3DProps>(
  function AirspaceScene3D({ className, cameraMode, onAnchorPositionChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const [cursor, setCursor] = useState('grab');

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
      renderer.toneMappingExposure = 1.06;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.touchAction = 'none';
      container.appendChild(renderer.domElement);

      // Scene & Swiss Daylight Backdrop (fog far beyond portrait zoom-out so board stays crystal sharp)
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(PALETTE.vellum);
      scene.fog = new THREE.Fog(PALETTE.vellum, 140, 320);

      // Camera
      const camera = new THREE.PerspectiveCamera(36, 1.6, 0.5, 420);

      // OrbitControls
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.minDistance = 16;
      controls.maxDistance = 210;
      controls.maxPolarAngle = Math.PI / 2.15;
      controls.minPolarAngle = 0.02;
      controls.panSpeed = 0.9;

      const getPose = (mode: '3d' | 'top', w: number, h: number) => {
        const aspect = Math.max(0.38, w / Math.max(1, h));
        const halfV = THREE.MathUtils.degToRad(36 / 2);
        const tanV = Math.tan(halfV);
        const halfBoardW = 20.8; // full 36 slab + plinth + drone overhang margins
        const halfBoardD = 14.5; // full 24 slab + HUD vertical margin
        const distFitW = halfBoardW / (tanV * aspect);

        if (mode === 'top') {
          const distFitH = halfBoardD / (tanV * 0.78);
          const d = Math.max(distFitW, distFitH) * 1.05;
          // Keep pos.z > target.z so North (-Z) ALWAYS stays upright at top of screen!
          return {
            pos: new THREE.Vector3(0, d, 0.35),
            target: new THREE.Vector3(0, 0, 0),
          };
        }

        // Dramatic ~42° architectural perspective over basin, guaranteed to fit full slab at any aspect ratio
        const tiltRad = THREE.MathUtils.degToRad(42);
        const distFitH = (halfBoardD * Math.cos(tiltRad) + 4.5 * Math.sin(tiltRad)) / (tanV * 0.62);
        const d = Math.max(distFitW * 1.04, distFitH) * 1.04;
        return {
          pos: new THREE.Vector3(0, d * Math.cos(tiltRad), d * Math.sin(tiltRad) + 0.6),
          target: new THREE.Vector3(0, 0.1, 0.6),
        };
      };

      const initialPose = getPose(cameraModeRef.current, container.clientWidth || 1024, container.clientHeight || 768);
      camera.position.copy(initialPose.pos);
      controls.target.copy(initialPose.target);
      controls.update();

      triggerCameraModeRef.current = (mode: '3d' | 'top') => {
        const rect = container.getBoundingClientRect();
        const targetPose = getPose(mode, rect.width || 1024, rect.height || 768);
        if (reducedMotion) {
          cameraAnimRef.current = null;
          camera.position.copy(targetPose.pos);
          controls.target.copy(targetPose.target);
          controls.update();
          return;
        }
        cameraAnimRef.current = {
          startMs: performance.now(),
          fromPos: camera.position.clone(),
          toPos: targetPose.pos,
          fromTarget: controls.target.clone(),
          toTarget: targetPose.target,
        };
      };

      controls.addEventListener('start', () => {
        cameraAnimRef.current = null;
      });

      // Soft Daylight Studio Lighting + Real Shadows
      const hemi = new THREE.HemisphereLight('#FFFFFF', '#DCD8CC', 1.12);
      scene.add(hemi);

      const sun = new THREE.DirectionalLight('#FFF9EE', 1.42);
      sun.position.set(22, 36, 18);
      sun.castShadow = true;
      sun.shadow.mapSize.width = 2048;
      sun.shadow.mapSize.height = 2048;
      sun.shadow.camera.near = 5;
      sun.shadow.camera.far = 95;
      sun.shadow.camera.left = -26;
      sun.shadow.camera.right = 26;
      sun.shadow.camera.top = 20;
      sun.shadow.camera.bottom = -20;
      sun.shadow.bias = -0.0006;
      sun.shadow.radius = 2.5;
      scene.add(sun);

      const fill = new THREE.DirectionalLight('#D9EDF5', 0.48);
      fill.position.set(-24, 18, -16);
      scene.add(fill);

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
      let droneCutoutTex: THREE.CanvasTexture | null = null;
      let terrainTopTex: THREE.CanvasTexture | null = null;

      // Diorama plinth base (warm matte architectural stone)
      const slabSideMat = new THREE.MeshStandardMaterial({ color: '#E4DFD2', roughness: 0.88, metalness: 0.02 });
      const plinthMat = new THREE.MeshStandardMaterial({ color: '#D7D1C2', roughness: 0.92, metalness: 0.01 });
      const topMat = new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.9, metalness: 0.01 });

      const slabMesh = new THREE.Mesh(
        new THREE.BoxGeometry(GRID_COLS, 1.4, GRID_ROWS),
        [slabSideMat, slabSideMat, topMat, plinthMat, slabSideMat, slabSideMat],
      );
      slabMesh.position.y = -0.7;
      slabMesh.castShadow = true;
      slabMesh.receiveShadow = true;
      terrainGroup.add(slabMesh);

      const lowerPlinth = new THREE.Mesh(new THREE.BoxGeometry(GRID_COLS + 1.2, 0.42, GRID_ROWS + 1.2), plinthMat);
      lowerPlinth.position.y = -1.61;
      lowerPlinth.castShadow = true;
      lowerPlinth.receiveShadow = true;
      terrainGroup.add(lowerPlinth);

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
      let animatedTubes: AnimatedTube[] = [];
      let lastScenarioId = '';
      let lastPlanRevision = -1;
      let animStartMs = performance.now();
      let lastTasksKey = '';
      let lastZonesKey = '';
      let lastRoutesKey = '';
      let lastAnchor: { x: number; y: number } | null = null;

      // Floating HTML overlay pools (crisp typography with zero React re-renders)
      const taskLabelEls = new Map<string, HTMLButtonElement>();
      const droneLabelEls = new Map<DroneId, HTMLButtonElement>();
      const caliperPillEl = document.createElement('div');
      caliperPillEl.className =
        'pointer-events-none absolute z-20 hidden -translate-x-1/2 -translate-y-1/2 rounded px-2 py-0.5 font-mono text-[10px] font-semibold text-white shadow-lg whitespace-nowrap tabular-nums';
      overlay.appendChild(caliperPillEl);

      // Rebuild terrain relief when scenario changes
      const rebuildScenarioTerrain = (scenario: ScenarioPreset) => {
        while (scenarioReliefGroup.children.length) {
          const obj = scenarioReliefGroup.children.pop()!;
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose();
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material.dispose();
          }
        }
        if (terrainTopTex) terrainTopTex.dispose();
        terrainTopTex = createTerrainTopTexture(scenario);
        topMat.map = terrainTopTex;
        topMat.needsUpdate = true;

        // Soft floodplain outer wash
        const washShape = buildSmoothRiverShape(scenario.riverPolygon, 0.45);
        const washGeo = new THREE.ShapeGeometry(washShape, 18);
        const washMesh = new THREE.Mesh(
          washGeo,
          new THREE.MeshBasicMaterial({
            color: PALETTE.water,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
          }),
        );
        washMesh.rotation.x = -Math.PI / 2;
        washMesh.position.y = 0.015;
        scenarioReliefGroup.add(washMesh);

        // Translucent shimmering core river channel
        const riverShape = buildSmoothRiverShape(scenario.riverPolygon, 0);
        const riverGeo = new THREE.ShapeGeometry(riverShape, 24);
        const riverMesh = new THREE.Mesh(
          riverGeo,
          new THREE.MeshPhysicalMaterial({
            color: '#97CCDB',
            map: waterTex,
            roughness: 0.18,
            metalness: 0.06,
            transparent: true,
            opacity: 0.88,
            reflectivity: 0.7,
          }),
        );
        riverMesh.rotation.x = -Math.PI / 2;
        riverMesh.position.y = 0.036;
        riverMesh.receiveShadow = true;
        scenarioReliefGroup.add(riverMesh);

        // Subtle terraced contour relief strips (#EAE6DC architectural paper layers)
        scenario.contourPolylines.forEach((poly, idx) => {
          if (poly.length < 2) return;
          const elev = 0.06 + idx * 0.045;
          const curve = new THREE.CatmullRomCurve3(poly.map((c) => gridToWorld(c.x, c.y, elev)));
          const geo = new THREE.TubeGeometry(curve, 24, 0.16, 6, false);
          geo.scale(1, 0.35, 1);
          const ridge = new THREE.Mesh(
            geo,
            new THREE.MeshStandardMaterial({ color: '#EAE6DC', roughness: 0.92, metalness: 0 }),
          );
          ridge.receiveShadow = true;
          ridge.castShadow = true;
          scenarioReliefGroup.add(ridge);
        });

        // Depot markers
        while (depotsGroup.children.length) {
          const obj = depotsGroup.children.pop()!;
          if (obj instanceof THREE.Mesh) obj.geometry.dispose();
        }
        for (const drone of scenario.drones) {
          const pad = new THREE.Mesh(
            new THREE.CylinderGeometry(0.58, 0.68, 0.07, 4),
            new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.75 }),
          );
          const wp = gridToWorld(drone.depot.x, drone.depot.y, 0.035);
          pad.position.copy(wp);
          pad.rotation.y = Math.PI / 4;
          pad.receiveShadow = true;
          depotsGroup.add(pad);

          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.45, 0.56, 24),
            new THREE.MeshBasicMaterial({ color: drone.color, side: THREE.DoubleSide }),
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(wp.x, 0.078, wp.z);
          depotsGroup.add(ring);
        }
      };

      const ensureDroneVisuals = (drones: DroneSpec[]) => {
        for (const [idx, drone] of drones.entries()) {
          if (droneVisuals.has(drone.id)) continue;
          const baseMat = new THREE.SpriteMaterial({
            color: 0xffffff,
            transparent: true,
            depthTest: true,
          });
          if (droneCutoutTex) baseMat.map = droneCutoutTex;
          const sprite = new THREE.Sprite(baseMat);
          sprite.scale.set(2.1 * DRONE_ASPECT, 2.1, 1);
          sprite.renderOrder = 20 + idx;
          dronesGroup.add(sprite);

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
            sprite,
            haloRing,
            shadowDisc,
            scanCone,
            holdRing,
            lastFacingX: 1,
            baseMat,
          });

          // Crisp HTML badge overlay
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className =
            'pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded bg-[#141517] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-white shadow-[0_3px_10px_rgba(20,21,23,0.22)] transition-transform hover:scale-105 cursor-pointer whitespace-nowrap';
          btn.style.borderBottom = `2px solid ${drone.color}`;
          btn.innerHTML = `<span>${drone.id}</span><span class="rounded bg-white/15 px-1 text-[8px] font-medium">${sensorCodes(drone.sensors)}</span>`;
          btn.onclick = (e) => {
            e.stopPropagation();
            missionStore.selectEntity({ kind: 'drone', id: drone.id });
          };
          overlay.appendChild(btn);
          droneLabelEls.set(drone.id, btn);
        }
      };

      const cancelDroneLoad = loadDroneCutoutTexture((tex) => {
        droneCutoutTex = tex;
        for (const visual of droneVisuals.values()) {
          visual.baseMat.map = tex;
          visual.baseMat.needsUpdate = true;
        }
      });

      const rebuildZones = (zones: NoFlyZone[]) => {
        while (zonesGroup.children.length) {
          const obj = zonesGroup.children.pop()!;
          obj.traverse((child) => {
            if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
              child.geometry.dispose();
              if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
              else child.material.dispose();
            }
          });
        }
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
            new THREE.PlaneGeometry(w, d),
            new THREE.MeshBasicMaterial({ map: floorTex, transparent: true, depthWrite: false }),
          );
          foot.rotation.x = -Math.PI / 2;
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
      };

      const rebuildTasks = (tasks: MissionTask[]) => {
        while (tasksGroup.children.length) {
          const obj = tasksGroup.children.pop()!;
          obj.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              child.geometry.dispose();
              if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
              else child.material.dispose();
            }
          });
        }
        const activeIds = new Set(tasks.map((t) => t.id));
        for (const [id, el] of taskLabelEls.entries()) {
          if (!activeIds.has(id)) {
            el.remove();
            taskLabelEls.delete(id);
          }
        }
        for (const task of tasks) {
          const mini = createSiteMiniature(task);
          mini.position.copy(gridToWorld(task.coord.x, task.coord.y, 0));
          tasksGroup.add(mini);

          if (!taskLabelEls.has(task.id)) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
              'pointer-events-auto absolute -translate-x-1/2 -translate-y-full flex flex-col items-center gap-0.5 cursor-pointer group focus:outline-none';
            btn.onclick = (e) => {
              e.stopPropagation();
              const cur = missionStore.getState();
              const alreadySelected =
                cur.selectedEntity?.kind === 'task' && cur.selectedEntity.id === task.id;
              if (alreadySelected || e.shiftKey) {
                missionStore.cycleTaskPriority(task.id);
              } else {
                missionStore.selectEntity({ kind: 'task', id: task.id });
              }
            };
            overlay.appendChild(btn);
            taskLabelEls.set(task.id, btn);
          }
        }
      };

      const rebuildRoutes = (state: MissionStoreState) => {
        while (routesGroup.children.length) {
          const obj = routesGroup.children.pop()!;
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose();
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material.dispose();
          }
        }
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
            const geo = new THREE.TubeGeometry(curve, Math.max(24, pPlan.waypoints.length * 4), 0.065, 6, false);
            const mesh = new THREE.Mesh(
              geo,
              new THREE.MeshBasicMaterial({
                color: drone.color,
                transparent: true,
                opacity: 0.22,
                depthWrite: false,
              }),
            );
            routesGroup.add(mesh);
          }
        }

        // Active outbound & return spline tubes
        for (const drone of state.drones) {
          const plan = activePlan.dronePlans[drone.id];
          if (!plan || plan.waypoints.length < 2) continue;
          const { transit, returnLeg } = splitPlanGridCoords(plan);
          const alt = DRONE_BASE_ALT[drone.id];

          const outCurve = buildElevatedCurve(transit, alt);
          if (outCurve) {
            const segs = Math.max(32, transit.length * 6);
            const geo = new THREE.TubeGeometry(outCurve, segs, 0.115, 8, false);
            const totalIndices = geo.index ? geo.index.count : geo.attributes.position.count;
            const mat = new THREE.MeshStandardMaterial({
              color: drone.color,
              roughness: 0.35,
              metalness: 0.1,
              emissive: drone.color,
              emissiveIntensity: 0.12,
            });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.castShadow = true;
            routesGroup.add(mesh);
            animatedTubes.push({ droneId: drone.id, mesh, totalIndices, isReturn: false });
          }

          const retCurve = buildElevatedCurve(returnLeg, alt - 0.72);
          if (retCurve) {
            const segs = Math.max(24, returnLeg.length * 4);
            const geo = new THREE.TubeGeometry(retCurve, segs, 0.055, 6, false);
            const totalIndices = geo.index ? geo.index.count : geo.attributes.position.count;
            const mat = new THREE.MeshBasicMaterial({
              color: drone.color,
              transparent: true,
              opacity: 0.42,
              depthWrite: false,
            });
            const mesh = new THREE.Mesh(geo, mat);
            routesGroup.add(mesh);
            animatedTubes.push({ droneId: drone.id, mesh, totalIndices, isReturn: true });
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
        return worldToGridClamped(hitPt.x, hitPt.z);
      };

      const onPointerMove = (e: PointerEvent) => {
        const state = missionStore.getState();
        const cell = getTerrainGridFromEvent(e);
        if (state.activeTool === 'add_task' && cell) {
          reticleMesh.visible = true;
          reticleMesh.position.copy(gridToWorld(cell.x, cell.y, 0.09));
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
        pointerDownClient = { x: e.clientX, y: e.clientY };
        const state = missionStore.getState();
        if (state.activeTool === 'block_zone') {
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
        if (moved > 6) return;

        const cell = getTerrainGridFromEvent(e);
        if (!cell) return;

        if (state.activeTool === 'add_task') {
          missionStore.addTaskAt(cell);
          return;
        }

        // Check zone click
        for (let i = state.noFlyZones.length - 1; i >= 0; i--) {
          const z = state.noFlyZones[i];
          if (z.active && pointInZone(cell, z)) {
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
        renderer.setSize(w, h, false);
        if (lastAspect === 0 || Math.abs(nextAspect - lastAspect) > 0.25) {
          lastAspect = nextAspect;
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
        if (state.scenarioId !== lastScenarioId) {
          lastScenarioId = state.scenarioId;
          rebuildScenarioTerrain(state.scenario);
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
        const tasksKey = JSON.stringify(state.tasks.map((t) => [t.id, t.priority, t.coord, t.requiredSensor, t.name]));
        if (tasksKey !== lastTasksKey) {
          lastTasksKey = tasksKey;
          rebuildTasks(state.tasks);
        }
        const activePlan = getActivePlan(state);
        const routesKey = `${state.planRevision}:${state.activeMode}:${state.showBeforeAfter}:${state.isDirty}:${zonesKey}`;
        if (routesKey !== lastRoutesKey) {
          lastRoutesKey = routesKey;
          rebuildRoutes(state);
        }

        // Smooth camera mode easing
        if (cameraAnimRef.current) {
          const anim = cameraAnimRef.current;
          const raw = clamp((nowMs - anim.startMs) / 600, 0, 1);
          const ease = 1 - Math.pow(1 - raw, 3);
          camera.position.lerpVectors(anim.fromPos, anim.toPos, ease);
          controls.target.lerpVectors(anim.fromTarget, anim.toTarget, ease);
          if (raw >= 1) cameraAnimRef.current = null;
        }
        controls.update();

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
          tube.mesh.geometry.setDrawRange(0, Math.floor(tube.totalIndices * drawP));
        }

        // Update 3D drones (uploaded KESTREL sprite cutout + halo + shadow + scan cone + hold orbit)
        const t = state.playback.currentTimeSec;
        const tasksById = new Map(state.tasks.map((task) => [task.id, task]));
        const rect = container.getBoundingClientRect();

        for (const [idx, drone] of state.drones.entries()) {
          const visual = droneVisuals.get(drone.id);
          if (!visual) continue;
          const plan = activePlan.dronePlans[drone.id];
          const pos = getDronePositionAtTime(plan, drone.depot, t);
          const tel = getLiveDroneTelemetry3D(plan, drone, t);
          const bob = reducedMotion ? 0 : Math.sin(nowMs * 0.003 + idx * 1.4) * 0.09;
          const droneY = DRONE_BASE_ALT[drone.id] + bob;
          const worldPos = gridToWorld(pos.x, pos.y, droneY);

          visual.sprite.position.copy(worldPos);
          if (Math.abs(tel.vx) > 0.02) visual.lastFacingX = tel.vx > 0 ? 1 : -1;
          const spriteW = 2.15 * DRONE_ASPECT;
          const spriteH = 2.15;
          visual.sprite.scale.set(spriteW * visual.lastFacingX, spriteH, 1);
          visual.baseMat.rotation = clamp(-tel.vx * 0.032, -0.2, 0.2);

          visual.haloRing.position.set(worldPos.x, droneY - 0.72, worldPos.z);
          visual.shadowDisc.position.set(worldPos.x, 0.06, worldPos.z);
          visual.shadowDisc.scale.setScalar(1 + bob * 0.35);

          // Sensor scan cone when hovering over a task
          if (tel.activeScanTaskId) {
            const stask = tasksById.get(tel.activeScanTaskId);
            const c = stask ? sensorColor(stask.requiredSensor, drone.color) : drone.color;
            const cmat = visual.scanCone.material as THREE.MeshBasicMaterial;
            cmat.color.set(c);
            cmat.opacity = reducedMotion ? 0.22 : 0.16 + Math.sin(nowMs * 0.009) * 0.08;
            visual.scanCone.visible = true;
            visual.scanCone.position.set(worldPos.x, droneY / 2 - 0.15, worldPos.z);
            visual.scanCone.rotation.y = reducedMotion ? 0 : nowMs * 0.0025;
          } else {
            visual.scanCone.visible = false;
          }

          // Hold orbit ring
          if (tel.activeHoldRemainingSec > 0.05) {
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
            const proj = projectWorldToContainer(new THREE.Vector3(worldPos.x, droneY - (isCompactView ? 0.55 : 0.85), worldPos.z));
            if (proj && proj.x > -40 && proj.x < rect.width + 40 && proj.y > -20 && proj.y < rect.height + 20) {
              const cx = isCompactView ? clamp(proj.x, 22, rect.width - 22) : proj.x;
              labelEl.style.display = 'inline-flex';
              labelEl.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(proj.y)}px, 0) translate(-50%, -50%)`;
              const sensorSpan = labelEl.querySelectorAll('span')[1];
              if (sensorSpan) (sensorSpan as HTMLElement).style.display = isCompactView ? 'none' : 'inline';
              labelEl.style.fontSize = isCompactView ? '8px' : '9.5px';
            } else {
              labelEl.style.display = 'none';
            }
          }
        }

        // Update floating task pins & Before/After delta pills
        const completedIds = getCompletedTaskIdsAtTime(activePlan, t);
        const unassignedSet = new Set(activePlan.unassigned.map((u) => u.taskId));
        const diffByTask = new Map(diff.rows.map((r) => [r.taskId, r]));
        const selectedTaskId = state.selectedEntity?.kind === 'task' ? state.selectedEntity.id : null;
        const priorPlan = getPriorPlanForActiveMode(state);

        for (const task of state.tasks) {
          const el = taskLabelEls.get(task.id);
          if (!el) continue;
          const proj = projectWorldToContainer(gridToWorld(task.coord.x, task.coord.y, 1.35));
          if (!proj || proj.x < -60 || proj.x > rect.width + 60 || proj.y < -40 || proj.y > rect.height + 40) {
            el.style.display = 'none';
            continue;
          }
          const isCompactTask = rect.width < 520;
          const clampedX = isCompactTask ? clamp(proj.x, 48, rect.width - 48) : proj.x;
          el.style.display = 'flex';
          el.style.transform = `translate3d(${Math.round(clampedX)}px, ${Math.round(proj.y)}px, 0) translate(-50%, -100%)`;

          const row = diffByTask.get(task.id);
          const isDone = completedIds.has(task.id);
          const isMissed = unassignedSet.has(task.id);
          const isSel = selectedTaskId === task.id;
          const arrival = activePlan.taskArrivalMap[task.id]?.arrivalSec ?? null;
          const isP1 = task.priority === 'P1';
          const deltaText =
            state.showBeforeAfter && priorPlan && row && (row.status === 'handoff' || row.status === 'shifted')
              ? formatSignedDelta(row.deltaSec)
              : '';
          const addedBadge =
            state.showBeforeAfter && priorPlan && row?.status === 'added' && row.afterArrivalSec !== null
              ? formatClockMMSS(row.afterArrivalSec)
              : '';

          const dotBg = isP1 ? '#F9662C' : '#FFFFFF';
          const dotBorder = isSel ? '#141517' : isP1 ? '#FFFFFF' : task.priority === 'P2' ? '#141517' : '#6B6860';
          const dotFg = isP1 ? '#FFFFFF' : '#141517';
          const nextKey = `${isCompactTask}|${isSel}|${isDone}|${isMissed}|${task.priority}|${addedBadge}|${deltaText}|${arrival ?? ''}`;
          if (el.dataset.k !== nextKey) {
            el.dataset.k = nextKey;
            el.innerHTML =
              (addedBadge
                ? `<span class="rounded bg-[#F9662C] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white shadow">${addedBadge}</span>`
                : deltaText
                  ? `<span class="rounded bg-[#141517] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white shadow">${deltaText}</span>`
                  : '') +
              `<span class="inline-flex items-center gap-1 rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/94 ${isCompactTask ? 'px-1 py-0.5 text-[8.5px]' : 'px-1.5 py-0.5 text-[10px]'} font-semibold text-[#141517] shadow-sm backdrop-blur-sm whitespace-nowrap">` +
              `<span class="inline-flex ${isCompactTask ? 'size-3.5 text-[7.5px]' : 'size-4 text-[8.5px]'} items-center justify-center rounded-full font-mono font-bold" style="background:${dotBg};border:1.5px solid ${dotBorder};color:${dotFg}">${task.priority}</span>` +
              `<span>${task.name}</span>` +
              (isDone ? `<span class="size-2 rounded-full bg-[#00776B]" title="Completed"></span>` : '') +
              (isMissed ? `<span class="size-2 rounded-full bg-[#D92D20]" title="Unassigned"></span>` : '') +
              `</span>`;
          }
        }

        // Deconfliction 3D mid-air separation laser & caliper pill
        const activeConflict =
          activePlan.conflicts.find(
            (c) =>
              (state.selectedEntity?.kind === 'conflict' && state.selectedEntity.id === c.id) ||
              Math.abs(t - c.timeSec) <= 20,
          ) ?? null;

        if (activeConflict) {
          const dA = state.drones.find((d) => d.id === activeConflict.droneA)!;
          const dB = state.drones.find((d) => d.id === activeConflict.droneB)!;
          const pA = getDronePositionAtTime(activePlan.dronePlans[dA.id], dA.depot, t);
          const pB = getDronePositionAtTime(activePlan.dronePlans[dB.id], dB.depot, t);
          const distM = Math.hypot(pA.x - pB.x, pA.y - pB.y) * CELL_SIZE_M;
          const isClear = distM >= MIN_SEPARATION_M - 0.05;
          const color = isClear ? PALETTE.drones.K02 : PALETTE.closure;

          const vA = gridToWorld(pA.x, pA.y, DRONE_BASE_ALT[dA.id]);
          const vB = gridToWorld(pB.x, pB.y, DRONE_BASE_ALT[dB.id]);
          const mid = vA.clone().add(vB).multiplyScalar(0.5);
          const len = Math.max(0.05, vA.distanceTo(vB));

          laserMat.color.set(color);
          laserMesh.visible = true;
          laserMesh.position.copy(mid);
          laserMesh.scale.set(1, len, 1);
          laserMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vB.clone().sub(vA).normalize());
          laserEndA.visible = true;
          laserEndA.position.copy(vA);
          laserEndB.visible = true;
          laserEndB.position.copy(vB);

          conflictDiamond.visible = true;
          conflictDiamond.position.copy(gridToWorld(activeConflict.coord.x, activeConflict.coord.y, 1.8));
          conflictDiamond.rotation.y = nowMs * 0.002;

          const mp = projectWorldToContainer(mid.clone().add(new THREE.Vector3(-1.8, 1.35, 0)));
          if (mp) {
            caliperPillEl.style.display = 'block';
            caliperPillEl.style.left = `${Math.round(mp.x)}px`;
            caliperPillEl.style.top = `${Math.round(mp.y)}px`;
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
            const task = state.tasks.find((item) => item.id === sel.id);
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
          if (
            (next === null && lastAnchor !== null) ||
            (next !== null &&
              (lastAnchor === null || Math.abs(next.x - lastAnchor.x) > 1 || Math.abs(next.y - lastAnchor.y) > 1))
          ) {
            lastAnchor = next ? { x: Math.round(next.x), y: Math.round(next.y) } : null;
            cb(lastAnchor);
          }
        }

        renderer.render(scene, camera);
      };

      rafId = requestAnimationFrame(tick);

      return () => {
        cancelAnimationFrame(rafId);
        cancelDroneLoad();
        ro.disconnect();
        controls.dispose();
        window.removeEventListener('keydown', handleKeyDown);
        mediaListenerCleanup();
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        renderer.domElement.removeEventListener('pointerup', onPointerUp);
        if (terrainTopTex) terrainTopTex.dispose();
        if (droneCutoutTex) droneCutoutTex.dispose();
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
        className={`relative h-full w-full overflow-hidden bg-[#F6F5F0] select-none ${className ?? ''}`}
        style={{ cursor }}
      >
        <div
          ref={overlayRef}
          className="pointer-events-none fixed inset-0 z-[5] overflow-hidden"
          aria-hidden={false}
        />
      </div>
    );
  },
);
