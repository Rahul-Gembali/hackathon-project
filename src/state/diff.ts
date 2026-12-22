import type { DroneId, DronePlan, MissionPlanResult, MissionTask, SensorType, TaskPriority } from '../types/kestrel'

export function formatClockMMSS(sec: number | null | undefined): string {
  if (sec == null) return '-'
  const seconds = Math.max(0, Math.round(sec))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function formatSignedDelta(deltaSec: number | null): string {
  if (deltaSec === null) return ''
  const seconds = Math.round(Math.abs(deltaSec))
  if (seconds === 0) return ''
  const duration = seconds < 60 ? `${seconds}s` :
    `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${deltaSec < 0 ? '-' : '+'}${duration}`
}

export interface TaskHandoffRow {
  taskId: string
  name: string
  priority: TaskPriority
  requiredSensor: SensorType
  beforeDroneId: DroneId | null
  afterDroneId: DroneId | null
  beforeArrivalSec: number | null
  afterArrivalSec: number | null
  deltaSec: number | null
  status: 'unchanged' | 'added' | 'handoff' | 'shifted' | 'dropped' | 'recovered'
}

export interface PlanDiffSummary {
  rows: TaskHandoffRow[]
  handoffCount: number
  changedDroneIds: DroneId[]
  unchangedDroneIds: DroneId[]
  metricDeltas: {
    score: number
    coverageRatio: number
    lastReturnSec: number
    energyUsedWh: number
    violationsCount: number
  }
}

const droneIds: DroneId[] = ['K01', 'K02', 'K03', 'K04']

function routeSignature(plan: DronePlan | undefined) {
  if (!plan) return undefined
  return JSON.stringify([plan.taskIds, plan.holdSec, plan.waypoints.map(({ x, y }) => [x, y])])
}

export function computePlanDiff(tasks: MissionTask[], beforePlan: MissionPlanResult | null,
  afterPlan: MissionPlanResult): PlanDiffSummary {
  const rows = tasks.map((task): TaskHandoffRow => {
    const before = beforePlan?.taskArrivalMap[task.id]
    const after = afterPlan.taskArrivalMap[task.id]
    const deltaSec = before && after ? after.arrivalSec - before.arrivalSec : null
    let status: TaskHandoffRow['status'] = 'unchanged'
    if (beforePlan) {
      if (after && !before) status = Object.hasOwn(beforePlan.taskArrivalMap, task.id) ? 'recovered' : 'added'
      else if (before && !after) status = 'dropped'
      else if (before && after && before.droneId !== after.droneId) status = 'handoff'
      else if (deltaSec !== null && Math.abs(deltaSec) >= 1) status = 'shifted'
    }
    return {
      taskId: task.id, name: task.name, priority: task.priority, requiredSensor: task.requiredSensor,
      beforeDroneId: before?.droneId ?? null, afterDroneId: after?.droneId ?? null,
      beforeArrivalSec: before?.arrivalSec ?? null, afterArrivalSec: after?.arrivalSec ?? null,
      deltaSec, status,
    }
  })
  const changedDroneIds: DroneId[] = []
  const unchangedDroneIds: DroneId[] = []
  for (const id of droneIds) {
    const changed = !beforePlan || routeSignature(beforePlan.dronePlans[id]) !== routeSignature(afterPlan.dronePlans[id])
    if (changed) changedDroneIds.push(id)
    else unchangedDroneIds.push(id)
  }
  const after = afterPlan.metrics
  const before = beforePlan?.metrics ?? after
  return {
    rows, handoffCount: rows.filter(row => row.status === 'handoff').length, changedDroneIds, unchangedDroneIds,
    metricDeltas: {
      score: Math.round((after.score - before.score) * 100) / 100,
      coverageRatio: after.coverageRatio - before.coverageRatio,
      lastReturnSec: after.lastReturnSec - before.lastReturnSec,
      energyUsedWh: after.energyUsedWh - before.energyUsedWh,
      violationsCount: after.violationsCount - before.violationsCount,
    },
  }
}
