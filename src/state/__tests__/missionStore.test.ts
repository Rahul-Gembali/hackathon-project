import { describe, expect, it, vi } from 'vitest'
import { SCENARIOS } from '../../data/scenarios'
import { computePlanDiff, formatClockMMSS, formatSignedDelta } from '../diff'
import { createMissionStore, getActiveDiff, getActivePlan, getCompletedTaskIdsAtTime,
  getPriorPlanForActiveMode } from '../missionStore'

describe('mission store', () => {
  it('initializes both Highwater plans and clones the editable inputs', () => {
    const state = createMissionStore().getState()
    expect(state).toMatchObject({
      scenarioId: 'highwater', activeMode: 'kestrel', isDrawerOpen: false, isDirty: false,
      beforePlan: null, beforeGreedyPlan: null, showBeforeAfter: false,
      playback: { currentTimeSec: 0, isPlaying: false, speedMultiplier: 5 },
    })
    expect(state.drones[0].depot).not.toBe(SCENARIOS[0].drones[0].depot)
    expect(state.tasks[0].coord).not.toBe(SCENARIOS[0].tasks[0].coord)
    expect(state.noFlyZones).not.toBe(SCENARIOS[0].noFlyZones)
    for (const plan of [state.kestrelPlan, state.greedyPlan]) {
      expect(plan.metrics).toMatchObject({ violationsCount: 0, coverageRatio: 1 })
    }
  })

  it('shows the computed Highwater clinic call and handoffs', () => {
    const store = createMissionStore()
    store.runScenarioProof()
    const state = store.getState()
    const diff = getActiveDiff(state)
    const row = (name: string) => diff.rows.find(item => item.name === name)!
    expect(state.showBeforeAfter).toBe(true)
    expect(state.selectedEntity).toEqual({ kind: 'task', id: 'hw-clinic' })
    expect(row('Clinic')).toMatchObject({ status: 'added', afterDroneId: 'K01', afterArrivalSec: 260 })
    expect(formatClockMMSS(row('Clinic').afterArrivalSec)).toBe('04:20')
    expect(row('School')).toMatchObject({ status: 'handoff', beforeDroneId: 'K02', afterDroneId: 'K04' })
    expect(row('School').afterArrivalSec).toBeCloseTo(363.3333333333333)
    expect(formatClockMMSS(row('School').afterArrivalSec)).toBe('06:03')
    const pump = row('Pump house')
    expect(pump).toMatchObject({ status: 'handoff', beforeDroneId: 'K01', afterDroneId: 'K02' })
    expect(formatClockMMSS(pump.beforeArrivalSec)).toBe('04:30')
    expect(formatClockMMSS(pump.afterArrivalSec)).toBe('05:42')
    expect(formatSignedDelta(pump.deltaSec)).toBe('+1m 12s')
    expect(diff.handoffCount).toBe(3)
    expect(state.kestrelPlan.metrics.score).toBeGreaterThan(state.greedyPlan.metrics.score)
  })

  it('scrubs Dam breach to the resolved K01 and K03 conflict', () => {
    const store = createMissionStore()
    store.selectScenario('dambreach')
    store.setPlannerMode('greedy')
    store.setPlaying(true)
    store.runScenarioProof()
    const state = store.getState()
    expect(state.playback).toMatchObject({ currentTimeSec: 100, isPlaying: false })
    expect(state.selectedEntity).toEqual({ kind: 'conflict', id: 'K01-K03' })
    expect(getActivePlan(state).conflicts.find(item => item.id === 'K01-K03')).toMatchObject({
      droneA: 'K01', droneB: 'K03', resolved: true, resolvedSeparationM: 124.9,
    })
  })

  it('hands off Ferry landing after the Squall line battery drain', () => {
    const store = createMissionStore()
    store.selectScenario('squall')
    store.runScenarioProof()
    const state = store.getState()
    expect(state.drones.find(drone => drone.id === 'K02')?.initialChargePct).toBe(32)
    expect(state.selectedEntity).toEqual({ kind: 'task', id: 'sq-ferry' })
    expect(getActiveDiff(state).rows.find(item => item.taskId === 'sq-ferry')).toMatchObject({
      status: 'handoff', beforeDroneId: 'K02', afterDroneId: 'K04',
    })
  })

  it('pauses edits and preserves completed South levee scans in both plans', () => {
    const store = createMissionStore()
    store.setPlaying(true)
    store.tickPlayback(24)
    expect(getCompletedTaskIdsAtTime(getActivePlan(store.getState()), 109.99).has('hw-levee')).toBe(false)
    expect(getCompletedTaskIdsAtTime(getActivePlan(store.getState()), 110).has('hw-levee')).toBe(true)
    store.cycleTaskPriority('hw-levee')
    store.removeTask('hw-levee')
    expect(store.getState().isDirty).toBe(false)
    store.cycleTaskPriority('hw-pump')
    expect(store.getState()).toMatchObject({ isDirty: true, playback: { currentTimeSec: 120, isPlaying: false } })
    expect(store.getState().tasks.find(task => task.id === 'hw-pump')?.priority).toBe('P3')
    store.replanFleet()
    const state = store.getState()
    expect(state).toMatchObject({ isDirty: false, dirtyHints: [], showBeforeAfter: true, playback: { currentTimeSec: 120 } })
    for (const plan of [state.kestrelPlan, state.greedyPlan]) {
      expect(plan.taskArrivalMap['hw-levee']).toEqual({ droneId: 'K02', arrivalSec: 80 })
      expect(plan.taskArrivalMap['hw-pump']!.arrivalSec).toBeGreaterThan(120)
    }
  })

  it('switches plans and matching histories without solving or resetting playback', () => {
    const store = createMissionStore()
    store.runScenarioProof()
    store.scrubTo(120)
    const before = store.getState()
    store.setPlannerMode('greedy')
    const after = store.getState()
    expect(getActivePlan(after)).toBe(before.greedyPlan)
    expect(getPriorPlanForActiveMode(after)).toBe(before.beforeGreedyPlan)
    for (const key of ['tasks', 'noFlyZones', 'beforePlan', 'planRevision', 'playback'] as const) {
      expect(after[key]).toBe(before[key])
    }
  })

  it('normalizes, pauses and tracks manual edits and resets them on demand', () => {
    const store = createMissionStore()
    const notify = vi.fn()
    const unsubscribe = store.subscribe(notify)
    store.setTaskDraft({ priority: 'P2' })
    store.setActiveTool('add_task')
    store.setDrawerOpen(true)
    store.scrubTo(25)
    store.setPlaying(true)
    store.addTaskAt({ x: -4, y: 40 }, { name: '  ', requiredSensor: 'lidar' })
    expect(store.getState()).toMatchObject({
      playback: { currentTimeSec: 25, isPlaying: false },
      selectedEntity: { kind: 'task', id: 'custom-task-1' },
      dirtyHints: ['Added Site 1 (P2 lidar)'],
    })
    expect(store.getState().tasks.at(-1)).toMatchObject({ name: 'Site 1', coord: { x: 0, y: 23 } })
    store.setTaskPriority('custom-task-1', 'P3')
    expect(store.getState().tasks.at(-1)?.priority).toBe('P3')
    store.removeTask('custom-task-1')
    expect(store.getState().selectedEntity).toBeNull()
    store.addTaskAt({ x: 0, y: 0 })
    expect(store.getState().tasks.at(-1)?.id).toBe('custom-task-2')
    store.addNoFlyZone({ xMin: 40, xMax: 3, yMin: 4, yMax: -5, label: 'Rescue' })
    expect(store.getState().noFlyZones).toEqual([
      { id: 'nfz-custom-1', label: 'Rescue', active: true, xMin: 3, xMax: 35, yMin: 0, yMax: 4 },
    ])
    store.toggleNoFlyZone('nfz-custom-1')
    expect(store.getState().noFlyZones[0].active).toBe(false)
    store.removeNoFlyZone('nfz-custom-1')
    expect(store.getState().noFlyZones).toEqual([])
    store.setDroneBattery('K01', 2)
    expect(store.getState().drones[0].initialChargePct).toBe(15)
    store.setShowBeforeAfter(true)
    const previousRevision = store.getState().planRevision
    store.setPlaybackSpeed(10)
    store.resetScenario()
    expect(store.getState()).toMatchObject({
      isDirty: false, activeTool: 'inspect', dirtyHints: [], selectedEntity: null,
      showBeforeAfter: false, planRevision: previousRevision + 1,
      playback: { currentTimeSec: 0, isPlaying: false, speedMultiplier: 10 },
    })
    expect(notify).toHaveBeenCalled()
    unsubscribe()
    notify.mockClear()
    store.setDrawerOpen(false)
    expect(notify).not.toHaveBeenCalled()
  })

  it('clamps scrubs and stops or restarts playback at the end', () => {
    const store = createMissionStore()
    const end = getActivePlan(store.getState()).metrics.lastReturnSec
    store.scrubTo(-10)
    expect(store.getState().playback.currentTimeSec).toBe(0)
    store.scrubTo(end + 10)
    expect(store.getState().playback.currentTimeSec).toBe(end)
    store.setPlaying(true)
    expect(store.getState().playback.currentTimeSec).toBe(0)
    store.setPlaybackSpeed(10)
    store.tickPlayback(2)
    expect(store.getState().playback.currentTimeSec).toBe(20)
    store.tickPlayback(end)
    expect(store.getState().playback).toMatchObject({ isPlaying: false, currentTimeSec: end })
  })
})

describe('plan diff', () => {
  it('formats missing values, arrivals and signed deltas', () => {
    expect([null, undefined, 0, 130, 270, 420].map(formatClockMMSS))
      .toEqual(['-', '-', '00:00', '02:10', '04:30', '07:00'])
    expect([null, 0, 80, -45, 120].map(formatSignedDelta))
      .toEqual(['', '', '+1m 20s', '-45s', '+2m 00s'])
  })

  it('distinguishes recovered, dropped and shifted tasks and compares route signatures', () => {
    const { tasks, kestrelPlan: before } = createMissionStore().getState()
    const after = structuredClone(before)
    const initial = computePlanDiff(tasks, null, before)
    expect(initial.changedDroneIds).toEqual(['K01', 'K02', 'K03', 'K04'])
    expect(initial.rows.every(row => row.status === 'unchanged' && row.beforeArrivalSec === null)).toBe(true)
    expect(Object.values(initial.metricDeltas)).toEqual([0, 0, 0, 0, 0])
    before.taskArrivalMap['hw-culvert'] = null
    after.taskArrivalMap['hw-school'] = null
    after.taskArrivalMap['hw-pump']!.arrivalSec += 1
    after.taskArrivalMap['hw-levee']!.arrivalSec += 0.5
    after.dronePlans.K01.holdSec += 10
    after.dronePlans.K03.waypoints[0].x += 1
    after.dronePlans.K02.taskIds.reverse()
    const diff = computePlanDiff(tasks, before, after)
    expect(Object.fromEntries(diff.rows.map(row => [row.taskId, row.status]))).toMatchObject({
      'hw-culvert': 'recovered', 'hw-school': 'dropped', 'hw-pump': 'shifted', 'hw-levee': 'unchanged',
    })
    expect(diff.changedDroneIds).toEqual(['K01', 'K02', 'K03'])
    expect(diff.unchangedDroneIds).toEqual(['K04'])
  })
})
