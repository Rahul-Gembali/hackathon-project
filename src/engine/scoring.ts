import { CELL_SIZE_M, MIN_RETURN_RESERVE_RATIO, PRIORITY_WEIGHTS, SCAN_DWELL_SEC,
  SCORE_HORIZON_SEC, SCORE_WEIGHTS } from '../config/constants'
import type { BatteryChargeSnapshot, DroneId, DronePlan, DroneSpec, GridCoord, MissionTask, NoFlyZone,
  PlanMetrics, UnassignedTask, WaypointSegment } from '../types/kestrel'
import { findPathAStar, isCellBlocked } from './astar'

export interface FrozenDroneState {
  droneId: DroneId
  startCoord: GridCoord
  position: GridCoord
  chargeSnapshots: BatteryChargeSnapshot[]
  startTimeSec: number
  remainingWh: number
  priorDistanceM: number
  priorEnergyUsedWh: number
  priorSegments: WaypointSegment[]
  priorWaypoints: GridCoord[]
  completedTaskIds: string[]
  completedArrivalsSec: Record<string, number>
}

export type Plans = Record<DroneId, DronePlan>
export type Simulation = { feasible: true; plan: DronePlan; reason?: never } |
  { feasible: false; reason: UnassignedTask['reason']; plan?: never }

export function flightDistanceM(from: GridCoord, to: GridCoord): number {
  return Math.hypot(to.x - from.x, to.y - from.y) * CELL_SIZE_M
}

export function segmentEnergyWh(drone: DroneSpec, segment: WaypointSegment): number {
  if (segment.kind === 'scan') return drone.scanWh * (segment.endSec - segment.startSec) / SCAN_DWELL_SEC
  return flightDistanceM(segment.from, segment.to) / 1000 * drone.burnWhPerKm
}

export function getChargeSnapshots(drone: DroneSpec, plan: DronePlan): BatteryChargeSnapshot[] {
  return plan.chargeSnapshots ?? [{
    timeSec: 0, energyUsedWh: 0,
    remainingWh: plan.returnChargePct / 100 * drone.batteryWh + plan.energyUsedWh,
  }]
}

export function remainingChargeWh(drone: DroneSpec, plan: DronePlan, timeSec: number, energyUsedWh: number): number {
  const snapshots = getChargeSnapshots(drone, plan)
  let snapshot = snapshots[0]
  for (const item of snapshots) {
    if (item.timeSec > timeSec) break
    snapshot = item
  }
  return Math.min(drone.batteryWh, Math.max(0, snapshot.remainingWh - (energyUsedWh - snapshot.energyUsedWh)))
}

export function chargePctAtTime(drone: DroneSpec, plan: DronePlan, timeSec: number): number {
  let energyUsedWh = 0
  for (const segment of plan.segments) {
    if (segment.startSec >= timeSec) break
    const elapsedFraction = Math.min(1, (timeSec - segment.startSec) / (segment.endSec - segment.startSec))
    energyUsedWh += segmentEnergyWh(drone, segment) * elapsedFraction
  }
  return remainingChargeWh(drone, plan, timeSec, energyUsedWh) / drone.batteryWh * 100
}

export function simulateDroneRoute(drone: DroneSpec, taskIds: string[], taskMap: Map<string, MissionTask>,
  zones: NoFlyZone[], holdSec: number, pathCache: Map<string, GridCoord[] | null>,
  frozen?: FrozenDroneState): Simulation {
  const tasks = taskIds.map(id => taskMap.get(id)!)
  if (tasks.some(t => !t || !drone.sensors.includes(t.requiredSensor))) {
    return { feasible: false, reason: 'no_matching_sensor' }
  }
  let coord = frozen?.position ?? drone.depot
  let time = frozen?.startTimeSec ?? 0
  const segments = [...(frozen?.priorSegments ?? [])]
  const waypoints = [...(frozen?.priorWaypoints ?? [])]
  const last = waypoints.at(-1)
  if (last?.x !== coord.x || last.y !== coord.y) waypoints.push(coord)
  const taskArrivalsSec = { ...frozen?.completedArrivalsSec }
  let distance = 0
  function emit(to: GridCoord, seconds: number, kind: WaypointSegment['kind'], taskId?: string) {
    segments.push({ from: coord, to, startSec: time, endSec: time + seconds, kind, taskId })
    time += seconds
    coord = to
  }
  if (!tasks.length) holdSec = 0
  if (holdSec > 0) {
    if (isCellBlocked(frozen?.startCoord ?? coord, zones)) return { feasible: false, reason: 'blocked_by_closure' }
    emit(coord, holdSec, 'hold')
  }
  if (frozen) {
    // Fly the fractional distance to the grid cell center before running A*.
    const metres = flightDistanceM(coord, frozen.startCoord)
    if (metres > 0) {
      distance += metres
      waypoints.push(frozen.startCoord)
      emit(frozen.startCoord, metres / drone.speedMs, tasks.length ? 'transit' : 'return', tasks[0]?.id)
    }
  }
  for (const task of [...tasks, undefined]) {
    const goal = task?.coord ?? drone.depot
    if (task || coord.x !== goal.x || coord.y !== goal.y) {
      const path = findPathAStar(coord, goal, zones, pathCache)
      if (!path) return { feasible: false, reason: 'blocked_by_closure' }
      let first = 0
      for (let i = 1; i < path.length; i++) {
        waypoints.push(path[i])
        const next = path[i + 1]
        if (next && (next.x === path[first].x || next.y === path[first].y)) continue
        const metres = (i - first) * CELL_SIZE_M
        distance += metres
        emit(path[i], metres / drone.speedMs, task ? 'transit' : 'return', task?.id)
        first = i
      }
    }
    if (task) {
      taskArrivalsSec[task.id] = time
      emit(coord, SCAN_DWELL_SEC, 'scan', task.id)
    }
  }
  const energy = distance / 1000 * drone.burnWhPerKm + tasks.length * drone.scanWh
  const remaining = (frozen?.remainingWh ?? drone.batteryWh * (drone.initialChargePct / 100)) - energy
  if (segments.length && remaining < drone.batteryWh * MIN_RETURN_RESERVE_RATIO - 1e-6) {
    return { feasible: false, reason: 'insufficient_battery_reserve' }
  }
  return { feasible: true, plan: {
    droneId: drone.id, taskIds: [...(frozen?.completedTaskIds ?? []), ...taskIds],
    waypoints, segments, taskArrivalsSec, holdSec,
    distanceM: (frozen?.priorDistanceM ?? 0) + distance,
    energyUsedWh: (frozen?.priorEnergyUsedWh ?? 0) + energy,
    returnChargePct: remaining / drone.batteryWh * 100,
    chargeSnapshots: frozen?.chargeSnapshots ?? [{
      timeSec: 0, energyUsedWh: 0, remainingWh: drone.batteryWh * (drone.initialChargePct / 100),
    }],
    returnTimeSec: segments.at(-1)?.endSec ?? 0,
  } }
}

export function evaluatePlanMetrics(drones: DroneSpec[], tasks: MissionTask[], dronePlans: Plans,
  violationsCount: number, runtimeMs: number): PlanMetrics {
  let startingWh = 0, energyUsedWh = 0, lastReturnSec = 0
  const arrivals: Record<string, number> = Object.create(null)
  for (const drone of drones) {
    const plan = dronePlans[drone.id]
    startingWh += plan.chargeSnapshots?.[0]?.remainingWh ?? drone.batteryWh * (drone.initialChargePct / 100)
    energyUsedWh += plan.energyUsedWh
    lastReturnSec = Math.max(lastReturnSec, plan.returnTimeSec)
    Object.assign(arrivals, plan.taskArrivalsSec)
  }
  const timely = (seconds: number) => Math.max(0, 1 - seconds / SCORE_HORIZON_SEC)
  let servedCount = 0, weights = 0, response = 0
  for (const task of tasks) {
    const weight = PRIORITY_WEIGHTS[task.priority]
    weights += weight
    if (arrivals[task.id] !== undefined) {
      servedCount++
      response += weight * timely(arrivals[task.id])
    }
  }
  const coverageRatio = tasks.length ? servedCount / tasks.length : 1
  const responsivenessR = weights ? response / weights : 1
  const raw = SCORE_WEIGHTS.coverage * coverageRatio + SCORE_WEIGHTS.responsiveness * responsivenessR +
    SCORE_WEIGHTS.makespan * timely(lastReturnSec) +
    SCORE_WEIGHTS.energy * (1 - (startingWh > 0 ? energyUsedWh / startingWh : 0))
  return { score: Math.round(raw * 100) / 100, coverageRatio, servedCount, totalTasks: tasks.length,
    responsivenessR, lastReturnSec, energyUsedWh, startingWh, violationsCount, runtimeMs }
}
