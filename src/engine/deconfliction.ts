import { CELL_SIZE_M, HOLD_STEP_SEC, MAX_HOLD_SEC, MIN_SEPARATION_M } from '../config/constants'
import type { ConflictRecord, DroneId, DronePlan, DroneSpec, GridCoord, MissionTask,
  WaypointSegment } from '../types/kestrel'
import { evaluatePlanMetrics, type Plans, type Simulation } from './scoring'

const round1 = (value: number) => Math.round(value * 10) / 10
const atDepot = (p: GridCoord, depot: GridCoord) => p.x === depot.x && p.y === depot.y

function interpolate(s: WaypointSegment, t: number) {
  const f = (t - s.startSec) / (s.endSec - s.startSec)
  return { x: s.from.x + (s.to.x - s.from.x) * f, y: s.from.y + (s.to.y - s.from.y) * f }
}

export function getDronePositionAtTime(plan: DronePlan, depot: GridCoord, t: number): GridCoord {
  const segment = plan.segments.find(s => s.startSec <= t && t < s.endSec)
  return segment && t < plan.returnTimeSec ? interpolate(segment, t) : depot
}

function velocity(s: WaypointSegment) {
  const dt = s.endSec - s.startSec
  return { x: (s.to.x - s.from.x) / dt, y: (s.to.y - s.from.y) / dt }
}

type Separation = { minDistanceM: number; timeSec: number; coord: GridCoord }

export function findPairwiseMinSeparation(planA: DronePlan, depotA: GridCoord,
  planB: DronePlan, depotB: GridCoord): Separation | null {
  let best: Separation | null = null
  let i = 0, j = 0
  while (i < planA.segments.length && j < planB.segments.length) {
    const a = planA.segments[i], b = planB.segments[j]
    if (a.endSec <= b.endSec) i++
    if (b.endSec <= a.endSec) j++
    const start = Math.max(a.startSec, b.startSec)
    const end = Math.min(a.endSec, b.endSec, planA.returnTimeSec, planB.returnTimeSec)
    if (end <= start || (a.kind === 'hold' && atDepot(a.from, depotA)) ||
        (b.kind === 'hold' && atDepot(b.from, depotB))) continue
    const p = interpolate(a, start), q = interpolate(b, start)
    const u = velocity(a), v = velocity(b)
    const x = p.x - q.x, y = p.y - q.y
    const dx = u.x - v.x, dy = u.y - v.y
    const speed2 = dx * dx + dy * dy
    const dt = speed2 ? Math.min(end - start, Math.max(0, -(x * dx + y * dy) / speed2)) : 0
    const minDistanceM = CELL_SIZE_M * Math.hypot(x + dx * dt, y + dy * dt)
    if (!best || minDistanceM < best.minDistanceM) {
      best = { minDistanceM, timeSec: start + dt, coord: {
        x: (p.x + q.x + (u.x + v.x) * dt) / 2,
        y: (p.y + q.y + (u.y + v.y) * dt) / 2,
      } }
    }
  }
  return best
}

export function detectConflicts(drones: DroneSpec[], plans: Plans): ConflictRecord[] {
  const conflicts: ConflictRecord[] = []
  for (const [i, a] of drones.entries()) {
    for (const b of drones.slice(i + 1)) {
      const sep = findPairwiseMinSeparation(plans[a.id], a.depot, plans[b.id], b.depot)
      if (!sep || sep.minDistanceM >= MIN_SEPARATION_M - 1e-3) continue
      conflicts.push({ id: `${a.id}-${b.id}`, droneA: a.id, droneB: b.id, timeSec: sep.timeSec,
        coord: sep.coord, initialSeparationM: round1(sep.minDistanceM),
        resolvedSeparationM: round1(sep.minDistanceM), resolutionAction: '', resolved: false })
    }
  }
  return conflicts.sort((a, b) => a.timeSec - b.timeSec)
}

interface Repair {
  drone: DroneSpec
  plans: Plans
  delta: number
  score: number
  separation: number
}

function prefer(a: Repair, b: Repair) {
  return a.score - b.score || b.delta - a.delta || b.drone.speedMs - a.drone.speedMs ||
    a.drone.id.localeCompare(b.drone.id)
}

export function resolveConflicts(drones: DroneSpec[], tasks: MissionTask[], initial: Plans,
  resimulate: (id: DroneId, hold: number) => Simulation) {
  let dronePlans = initial
  const history: ConflictRecord[] = []
  let pending = detectConflicts(drones, dronePlans)
  const fleet = new Map(drones.map(d => [d.id, d]))
  for (let iteration = 0; iteration < 12 && pending.length; iteration++) {
    let changed = false
    for (const conflict of pending) {
      const a = fleet.get(conflict.droneA)!, b = fleet.get(conflict.droneB)!
      let best: Repair | undefined
      for (const drone of [a, b]) {
        const held = dronePlans[drone.id].holdSec
        for (let delta = HOLD_STEP_SEC; held + delta <= MAX_HOLD_SEC; delta += HOLD_STEP_SEC) {
          const sim = resimulate(drone.id, held + delta)
          if (!sim.feasible || sim.plan.holdSec !== held + delta) continue
          const plans = { ...dronePlans, [drone.id]: sim.plan }
          const sep = findPairwiseMinSeparation(plans[a.id], a.depot, plans[b.id], b.depot)
          if (sep && sep.minDistanceM < MIN_SEPARATION_M - 1e-3) continue
          const next = detectConflicts(drones, plans)
          if (next.length >= pending.length && next.some(c => !pending.some(old =>
            old.id === c.id && old.initialSeparationM <= c.initialSeparationM))) continue
          const score = evaluatePlanMetrics(drones, tasks, plans, next.length, 0).score
          const candidate = { drone, plans, delta, score, separation: sep?.minDistanceM ?? Infinity }
          if (!best || prefer(candidate, best) > 0) best = candidate
        }
      }
      if (!best) continue
      const resolvedSeparationM = round1(best.separation)
      history.push({ ...conflict, resolved: true, resolvedSeparationM,
        resolutionAction: `${best.drone.id} held +${best.delta}s at launch → min sep ${resolvedSeparationM.toFixed(1)} m` })
      dronePlans = best.plans
      pending = detectConflicts(drones, dronePlans)
      changed = true
      break
    }
    if (!changed) break
  }
  return { dronePlans, conflicts: [...history, ...pending], violationsCount: pending.length }
}
