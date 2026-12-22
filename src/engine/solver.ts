import { CELL_SIZE_M, MIN_RETURN_RESERVE_RATIO, SCAN_DWELL_SEC } from '../config/constants'
import type { DroneId, DronePlan, DroneSpec, GridCoord, MissionPlanResult, MissionTask,
  NoFlyZone, PlannerMode, UnassignedTask, WaypointSegment } from '../types/kestrel'
import { findPathAStar, isCellBlocked } from './astar'
import { getDronePositionAtTime, resolveConflicts } from './deconfliction'
import { chargePctAtTime, evaluatePlanMetrics, flightDistanceM, getChargeSnapshots, remainingChargeWh,
  segmentEnergyWh, simulateDroneRoute, type FrozenDroneState, type Plans } from './scoring'

export interface SolveMissionInput {
  mode: PlannerMode
  drones: DroneSpec[]
  tasks: MissionTask[]
  noFlyZones: NoFlyZone[]
  pauseTimeSec?: number
  priorPlan?: MissionPlanResult | null
  chargeOverridesPct?: Partial<Record<DroneId, number>>
}

export interface ReplanFailure {
  droneId: DroneId
  reason: 'blocked_by_closure' | 'insufficient_battery_reserve'
  pauseTimeSec: number
  message: string
  blockingZoneIds?: string[]
  minReturnChargePct?: number
}

export class ReplanInfeasibleError extends Error {
  constructor(readonly failure: ReplanFailure) {
    super(failure.message)
    this.name = 'ReplanInfeasibleError'
  }
}

function returnFailure(drone: DroneSpec, reason: ReplanFailure['reason'], pauseTimeSec: number,
  start: GridCoord, position: GridCoord, zones: NoFlyZone[], cache: Map<string, GridCoord[] | null>): ReplanFailure {
  const { id: droneId, depot } = drone
  const blockingZoneIds = zones.filter(zone => zone.active && isCellBlocked(depot, [zone])).map(zone => zone.id)
  if (reason === 'blocked_by_closure') {
    const message = blockingZoneIds.length
      ? `${droneId} cannot return to depot because the depot lies inside an active no-fly zone.`
      : `${droneId} cannot return to depot because active no-fly zones block every route home.`
    return { droneId, reason, pauseTimeSec, message, blockingZoneIds }
  }

  const reservePct = MIN_RETURN_RESERVE_RATIO * 100
  const failure: ReplanFailure = { droneId, reason, pauseTimeSec,
    message: `${droneId} cannot reach depot with the required ${reservePct}% reserve.` }
  if (blockingZoneIds.length) return failure

  // Include the link from the exact pause position to the first grid cell.
  const path = findPathAStar(start, depot, zones, cache)
  const cells = path ? path.length - 1 : Math.hypot(start.x - depot.x, start.y - depot.y)
  const distanceM = cells * CELL_SIZE_M + flightDistanceM(position, start)
  const flightPct = distanceM * drone.burnWhPerKm * 100 / (1000 * drone.batteryWh)
  const required = Math.ceil(reservePct + flightPct - 1e-9)
  if (required > reservePct && required <= 100) {
    failure.minReturnChargePct = required
    failure.message = `${droneId} is airborne and needs at least ${required}% charge to reach depot with ${reservePct}% reserve.`
  }
  return failure
}

function freeze(drone: DroneSpec, plan: DronePlan, pause: number, overridePct: number | undefined): FrozenDroneState {
  const position = getDronePositionAtTime(plan, drone.depot, pause)
  const startCoord = { x: Math.round(position.x), y: Math.round(position.y) }
  const priorSegments: WaypointSegment[] = []
  const priorWaypoints = [drone.depot]
  let priorDistanceM = 0, priorEnergyUsedWh = 0
  for (const segment of plan.segments) {
    if (segment.startSec >= pause) break
    const s = segment.endSec <= pause ? segment : { ...segment, to: position, endSec: pause }
    priorSegments.push(s)
    const dx = s.to.x - s.from.x, dy = s.to.y - s.from.y
    const cells = Math.hypot(dx, dy)
    priorDistanceM += cells * CELL_SIZE_M
    priorEnergyUsedWh += segmentEnergyWh(drone, s)
    for (let i = 1; i < cells; i++) {
      priorWaypoints.push({ x: s.from.x + Math.sign(dx) * i, y: s.from.y + Math.sign(dy) * i })
    }
    if (cells > 0) priorWaypoints.push(s.to)
  }
  const completedTaskIds = plan.taskIds.filter(id => plan.taskArrivalsSec[id] + SCAN_DWELL_SEC <= pause)
  const completedArrivalsSec = Object.fromEntries(completedTaskIds.map(id => [id, plan.taskArrivalsSec[id]]))
  const chargeSnapshots = getChargeSnapshots(drone, plan).filter(item =>
    item.timeSec < pause || (item.timeSec === pause && overridePct === undefined))
  const remainingWh = overridePct === undefined ? remainingChargeWh(drone, plan, pause, priorEnergyUsedWh) :
    drone.batteryWh * (overridePct / 100)
  if (overridePct !== undefined) chargeSnapshots.push({ timeSec: pause, remainingWh, energyUsedWh: priorEnergyUsedWh })
  return { droneId: drone.id, position, startCoord, startTimeSec: pause, priorDistanceM, priorEnergyUsedWh,
    priorSegments, priorWaypoints, completedTaskIds, completedArrivalsSec, chargeSnapshots, remainingWh }
}

export function solveMission(input: SolveMissionInput): MissionPlanResult {
  const t0 = performance.now()
  const { tasks, mode, noFlyZones, pauseTimeSec = 0, priorPlan, chargeOverridesPct = {} } = input
  const drones = [...input.drones].sort((a, b) => a.id.localeCompare(b.id)).map(drone => {
    if (pauseTimeSec > 0 && priorPlan) return drone
    const startingChargePct = priorPlan ? chargePctAtTime(drone, priorPlan.dronePlans[drone.id], 0) : drone.initialChargePct
    const initialChargePct = chargeOverridesPct[drone.id] ?? startingChargePct
    return { ...drone, initialChargePct }
  })
  const taskMap = new Map(tasks.map(t => [t.id, t]))
  const cache = new Map<string, GridCoord[] | null>()
  const frozen = new Map<DroneId, FrozenDroneState>()
  const completed = new Set<string>()
  let plans = {} as Plans
  function simulate(d: DroneSpec, ids: string[], hold = 0) {
    return simulateDroneRoute(d, ids, taskMap, noFlyZones, hold, cache, frozen.get(d.id))
  }
  function route(p: DronePlan) {
    return p.taskIds.slice(frozen.get(p.droneId)?.completedTaskIds.length ?? 0)
  }
  for (const d of drones) {
    if (pauseTimeSec > 0 && priorPlan) {
      const state = freeze(d, priorPlan.dronePlans[d.id], pauseTimeSec, chargeOverridesPct[d.id])
      frozen.set(d.id, state)
      state.completedTaskIds.forEach(id => completed.add(id))
    }
    const base = simulate(d, [])
    if (!base.feasible) {
      if (base.reason !== 'blocked_by_closure' && base.reason !== 'insufficient_battery_reserve') {
        throw new Error(`${d.id} cannot return to depot: ${base.reason}`)
      }
      const state = frozen.get(d.id)
      throw new ReplanInfeasibleError(returnFailure(d, base.reason, pauseTimeSec,
        state?.startCoord ?? d.depot, state?.position ?? d.depot, noFlyZones, cache))
    }
    plans[d.id] = base.plan
  }
  const pending = tasks.filter(t => !completed.has(t.id)).sort((a, b) => a.id.localeCompare(b.id))
  const eligible = (task: MissionTask) => drones.filter(d => d.sensors.includes(task.requiredSensor))
  const score = (p: Plans) => evaluatePlanMetrics(drones, tasks, p, 0, 0).score

  function bestInsertion(base: Plans, task: MissionTask, threshold = -Infinity) {
    let best: Plans | undefined
    for (const d of eligible(task)) {
      const ids = route(base[d.id])
      for (let i = 0; i <= ids.length; i++) {
        const trial = [...ids]
        trial.splice(i, 0, task.id)
        const sim = simulate(d, trial)
        if (!sim.feasible) continue
        const candidate = { ...base, [d.id]: sim.plan }
        const value = score(candidate)
        if (value > threshold + 1e-4) {
          best = candidate
          threshold = value
        }
      }
    }
    return best
  }

  if (mode === 'kestrel') {
    const ordered = [...pending].sort((a, b) => a.priority.localeCompare(b.priority) ||
      eligible(a).length - eligible(b).length || a.id.localeCompare(b.id))
    for (const task of ordered) plans = bestInsertion(plans, task) ?? plans
    for (let pass = 0; pass < 3; pass++) {
      let best = plans
      for (const task of pending) {
        const owner = drones.find(d => plans[d.id].taskIds.includes(task.id))
        let base = plans
        if (owner) {
          const removal = simulate(owner, route(plans[owner.id]).filter(id => id !== task.id))
          if (!removal.feasible) continue
          base = { ...plans, [owner.id]: removal.plan }
        }
        best = bestInsertion(base, task, score(best)) ?? best
      }
      if (best === plans) break
      plans = best
    }
  } else {
    const remaining = new Set(pending)
    while (remaining.size) {
      let best: { task: MissionTask; plan: DronePlan; cells: number } | undefined
      for (const d of drones) {
        const ids = route(plans[d.id])
        const tail = ids.length ? taskMap.get(ids[ids.length - 1])!.coord :
          frozen.get(d.id)?.startCoord ?? d.depot
        for (const task of remaining) {
          const sim = simulate(d, [...ids, task.id])
          if (!sim.feasible) continue
          const cells = findPathAStar(tail, task.coord, noFlyZones, cache)!.length - 1
          if (!best || cells < best.cells) best = { task, plan: sim.plan, cells }
        }
      }
      if (!best) break
      plans[best.plan.droneId] = best.plan
      remaining.delete(best.task)
    }
  }

  const unassigned: UnassignedTask[] = []
  for (const task of pending) {
    if (drones.some(d => plans[d.id].taskIds.includes(task.id))) continue
    const matches = eligible(task)
    const blocked = matches.some(d => simulate(d, [...route(plans[d.id]), task.id]).reason === 'blocked_by_closure')
    unassigned.push({ taskId: task.id, reason: !matches.length ? 'no_matching_sensor' :
      blocked ? 'blocked_by_closure' : 'insufficient_battery_reserve' })
  }
  const { dronePlans, conflicts, violationsCount } = resolveConflicts(drones, tasks, plans,
    (id, hold) => simulate(drones.find(d => d.id === id)!, route(plans[id]), hold))
  const taskArrivalMap: MissionPlanResult['taskArrivalMap'] = Object.fromEntries(tasks.map(t => [t.id, null]))
  for (const { id } of drones) {
    for (const [taskId, arrivalSec] of Object.entries(dronePlans[id].taskArrivalsSec)) {
      taskArrivalMap[taskId] = { droneId: id, arrivalSec }
    }
  }
  const runtimeMs = Math.max(0.1, Math.round((performance.now() - t0) * 10) / 10)
  const metrics = evaluatePlanMetrics(drones, tasks, dronePlans, violationsCount, runtimeMs)
  return { mode, dronePlans, unassigned, conflicts, metrics, taskArrivalMap }
}
