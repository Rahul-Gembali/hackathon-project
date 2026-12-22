import { describe, expect, it } from 'vitest'
import { SCENARIOS } from '../../data/scenarios'
import type { ScenarioPreset } from '../../types/kestrel'
import { findPathAStar, isCellBlocked } from '../astar'
import { detectConflicts, getDronePositionAtTime } from '../deconfliction'
import { ReplanInfeasibleError, solveMission } from '../solver'

const [highwater, dam, squall] = SCENARIOS
function edited(scenario: ScenarioPreset) {
  const { addTask, addZone, drainDrone } = scenario.quickDemoAction!
  return {
    ...scenario,
    tasks: addTask ? [...scenario.tasks, addTask] : scenario.tasks,
    noFlyZones: addZone ? [...scenario.noFlyZones, addZone] : scenario.noFlyZones,
    drones: scenario.drones.map(d => d.id === drainDrone?.droneId ?
      { ...d, initialChargePct: drainDrone.chargePct } : d),
  }
}
const clinic = edited(highwater)
const drained = edited(squall)
const plan = (scenario: ScenarioPreset) => solveMission({ ...scenario, mode: 'kestrel' })

describe('Highwater', () => {
  it('covers all six sites with K01 at 15% at launch', () => {
    const drones = highwater.drones.map(d => d.id === 'K01' ? { ...d, initialChargePct: 15 } : d)
    const result = solveMission({ ...highwater, drones, mode: 'kestrel', pauseTimeSec: 0 })
    expect(result.metrics).toMatchObject({ servedCount: 6, coverageRatio: 1, violationsCount: 0 })
    expect(result.dronePlans.K01.returnChargePct).toBeGreaterThanOrEqual(15)
  })

  it('identifies every active closure covering the K02 depot at 10 seconds', () => {
    const { x, y } = highwater.drones.find(d => d.id === 'K02')!.depot
    const zone = { id: 'a', label: 'Depot', active: true, xMin: x, xMax: x, yMin: y, yMax: y }
    const noFlyZones = [zone, { ...zone, id: 'b' }, { ...zone, id: 'inactive', active: false }]
    const priorPlan = plan(highwater)
    expect(() => solveMission({ ...highwater, mode: 'kestrel', priorPlan, pauseTimeSec: 10, noFlyZones }))
      .toThrowError(expect.objectContaining({ failure: expect.objectContaining({
        droneId: 'K02', reason: 'blocked_by_closure', pauseTimeSec: 10, blockingZoneIds: ['a', 'b'],
      }) }))
  })

  it('charges for the shortest clear detour and rounds the return requirement up', () => {
    const drone = { ...highwater.drones.find(d => d.id === 'K02')!, speedMs: 10, batteryWh: 100, burnWhPerKm: 21 }
    const { x, y } = drone.depot
    const tasks = [{ ...highwater.tasks[0], coord: { x: x + 5, y } }]
    const priorPlan = solveMission({ mode: 'kestrel', drones: [drone], tasks, noFlyZones: [] })
    const noFlyZones = [{ id: 'detour', label: 'Detour', active: true, xMin: x + 2, xMax: x + 2, yMin: y, yMax: y }]
    const replan = (chargePct: number) => solveMission({ mode: 'kestrel', tasks, noFlyZones,
      drones: [drone], priorPlan, pauseTimeSec: 40, chargeOverridesPct: { K02: chargePct } })
    // Six clear cells at 21 Wh/km cost 12.6 Wh in addition to the 15 Wh reserve.
    expect(() => replan(27)).toThrowError(ReplanInfeasibleError)
    expect(() => replan(27)).toThrowError(expect.objectContaining({ failure: expect.objectContaining({
      reason: 'insufficient_battery_reserve', minReturnChargePct: 28,
    }) }))
    const recovered = replan(28).dronePlans.K02
    expect(recovered.returnChargePct).toBeCloseTo(15.4)
    expect(recovered.segments.filter(s => s.startSec >= 40).every(s => s.kind === 'return')).toBe(true)
  })

  it('assigns Clinic to K01 and hands Pump house to another drone after the closure', () => {
    const before = plan(highwater)
    const after = plan(clinic)
    expect(before.taskArrivalMap['hw-pump']?.droneId).toBe('K01')
    expect(after.taskArrivalMap['hw-clinic']?.droneId).toBe('K01')
    const newOwner = after.taskArrivalMap['hw-pump']?.droneId
    expect(newOwner).toBeDefined()
    expect(newOwner).not.toBe('K01')
    expect(before.metrics.violationsCount).toBe(0)
    expect(after.metrics.violationsCount).toBe(0)
  })

  it('beats Greedy on score after the clinic call', () => {
    const greedy = solveMission({ ...clinic, mode: 'greedy' })
    expect(plan(clinic).metrics.score).toBeGreaterThan(greedy.metrics.score)
  })
})

it('resolves the Dam breach crossing between sample times', () => {
  const result = plan(dam)
  const conflict = result.conflicts.find(c => c.droneA === 'K01' && c.droneB === 'K03')!
  expect(conflict.timeSec).toBeCloseTo(100)
  expect(conflict.initialSeparationM).toBeLessThan(1)
  expect(conflict.resolved).toBe(true)
  expect(result.dronePlans.K03.holdSec).toBe(20)
  expect(conflict.resolvedSeparationM).toBeCloseTo(124.9, 1)
  expect(result.metrics.violationsCount).toBe(0)
})

it('hands off Ferry landing after the Squall line drain', () => {
  expect(plan(squall).taskArrivalMap['sq-ferry']?.droneId).toBe('K02')
  const after = plan(drained)
  expect(after.taskArrivalMap['sq-ferry']?.droneId).toBe('K04')
  expect(after.taskArrivalMap['sq-jetty']?.droneId).toBe('K02')
  expect(after.dronePlans.K02.returnChargePct).toBeGreaterThanOrEqual(15)
  expect(after.metrics.violationsCount).toBe(0)
})

it.each([highwater, clinic, dam, squall, drained])('compares both planners on $title ($tasks.length tasks)', scenario => {
  const kestrel = plan(scenario)
  const greedy = solveMission({ ...scenario, mode: 'greedy' })
  for (const result of [kestrel, greedy]) {
    expect(result.metrics.violationsCount).toBe(0)
    expect(detectConflicts(scenario.drones, result.dronePlans)).toEqual([])
    expect(result.unassigned).toEqual([])
    for (const drone of scenario.drones) {
      const route = result.dronePlans[drone.id]
      expect(route.returnChargePct).toBeGreaterThanOrEqual(15)
      for (const id of route.taskIds) {
        expect(drone.sensors).toContain(scenario.tasks.find(t => t.id === id)!.requiredSensor)
      }
    }
  }
  expect(kestrel.metrics.score).toBeGreaterThanOrEqual(greedy.metrics.score)
  if (scenario.id === 'squall') expect(kestrel.metrics.score).toBeGreaterThan(greedy.metrics.score)
})

it('preserves completed scans and resumes at the exact pause positions', () => {
  const priorPlan = plan(highwater)
  const result = solveMission({ ...highwater, mode: 'kestrel', noFlyZones: clinic.noFlyZones,
    pauseTimeSec: 120, priorPlan })
  expect(result.taskArrivalMap['hw-levee']).toEqual({ droneId: 'K02', arrivalSec: 80 })
  expect(result.dronePlans.K02.segments.filter(s => s.kind === 'scan' && s.taskId === 'hw-levee'))
    .toHaveLength(1)
  for (const d of highwater.drones) {
    const old = priorPlan.dronePlans[d.id]
    const { x, y } = getDronePositionAtTime(old, d.depot, 120)
    const segments = result.dronePlans[d.id].segments
    expect(segments.filter(s => s.endSec <= 120)).toEqual(old.segments
      .filter(s => s.startSec < 120).map(s => s.endSec <= 120 ? s : { ...s, endSec: 120, to: { x, y } }))
    expect(segments.find(s => s.startSec === 120)?.from).toEqual({ x, y })
    expect(getDronePositionAtTime(result.dronePlans[d.id], d.depot, 120)).toEqual({ x, y })
  }
})

it('evacuates a new closure, detours around it and rejects blocked destinations', () => {
  const zones = [{ ...clinic.noFlyZones[0], xMin: 1, xMax: 3, yMin: 0, yMax: 2 }]
  const start = { x: 0, y: 1 }, goal = { x: 4, y: 1 }, trapped = { x: 2, y: 1 }
  const path = findPathAStar(start, goal, zones)!
  expect(path).toHaveLength(9)
  expect(path.some(c => isCellBlocked(c, zones))).toBe(false)
  expect(findPathAStar(trapped, goal, zones)).toHaveLength(3)
  expect(findPathAStar(start, trapped, zones)).toBeNull()
  expect(findPathAStar(start, goal, [{ ...zones[0], yMax: 23 }])).toBeNull()
})

it('classifies sensor, closure and reserve failures', () => {
  const drone = { ...highwater.drones[1], initialChargePct: 16 }
  const result = solveMission({ mode: 'kestrel', drones: [drone], tasks: highwater.tasks,
    noFlyZones: [{ ...clinic.noFlyZones[0], xMin: 28, xMax: 28 }] })
  expect(result.unassigned).toEqual(expect.arrayContaining([
    { taskId: 'hw-spillway', reason: 'no_matching_sensor' },
    { taskId: 'hw-pump', reason: 'blocked_by_closure' },
    { taskId: 'hw-school', reason: 'insufficient_battery_reserve' },
  ]))
})
