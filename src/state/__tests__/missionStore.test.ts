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

  it('adds a practice stop once and plans its scan only after replan', () => {
    const store = createMissionStore()
    const initial = store.getState()
    store.addPracticeStop('db-lookout')
    expect(store.getState()).toBe(initial)

    store.addPracticeStop('hw-water-tower')
    store.addPracticeStop('hw-water-tower')
    const pending = store.getState()
    expect(pending.tasks.filter(task => task.id === 'hw-water-tower')).toHaveLength(1)
    expect(pending).toMatchObject({
      isDirty: true,
      selectedEntity: { kind: 'task', id: 'hw-water-tower' },
    })
    expect(pending.kestrelPlan).toBe(initial.kestrelPlan)

    store.replanFleet()
    expect(store.getState()).toMatchObject({ isDirty: false, replanError: null })
    expect(store.getState().kestrelPlan.taskArrivalMap['hw-water-tower']?.arrivalSec).toBeGreaterThan(0)

    store.resetScenario()
    expect(store.getState().tasks.some(task => task.id === 'hw-water-tower')).toBe(false)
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

describe('Highwater mid-mission replan recovery', () => {
  function atTenSeconds() {
    const store = createMissionStore()
    store.setPlaying(true)
    store.tickPlayback(2)
    expect(store.getState().playback.currentTimeSec).toBe(10)
    return store
  }

  function blockDepot(store: ReturnType<typeof createMissionStore>) {
    const { x, y } = store.getState().drones.find(d => d.id === 'K02')!.depot
    store.addNoFlyZone({ xMin: x, xMax: x, yMin: y, yMax: y })
    return store.getState().noFlyZones.at(-1)!.id
  }

  function expectRejected(store: ReturnType<typeof createMissionStore>) {
    const prior = store.getState()
    expect(() => store.replanFleet()).not.toThrow()
    store.setPlaying(true)
    store.tickPlayback(1)
    const state = store.getState()
    expect(state).toMatchObject({ isDirty: true, showBeforeAfter: prior.showBeforeAfter,
      planRevision: prior.planRevision, playback: { isPlaying: false, currentTimeSec: 10 },
      replanError: { droneId: 'K02', pauseTimeSec: 10, message: expect.stringContaining('K02') } })
    expect(state.kestrelPlan).toBe(prior.kestrelPlan)
    expect(state.greedyPlan).toBe(prior.greedyPlan)
    expect(state.committedSnapshot).toBe(prior.committedSnapshot)
    return state.replanError!
  }

  it('reopens only the K02 depot closure and immediately replans', () => {
    const store = atTenSeconds()
    store.addNoFlyZone({ xMin: 0, xMax: 0, yMin: 0, yMax: 0 })
    const id = blockDepot(store)
    expect(expectRejected(store)).toMatchObject({ reason: 'blocked_by_closure', blockingZoneIds: [id] })
    store.applyReplanRecovery()
    const state = store.getState()
    expect(state.noFlyZones.filter(zone => zone.active).map(zone => zone.id)).toEqual(['nfz-custom-1'])
    expect(state).toMatchObject({ replanError: null, isDirty: false, dirtyHints: [], showBeforeAfter: true,
      committedSnapshot: { currentTimeSec: 10, noFlyZones: state.noFlyZones } })
  })

  it('restores the minimum airborne K02 charge and lands with reserve in both plans', () => {
    const store = atTenSeconds()
    store.setDroneBattery('K02', 15)
    const failure = expectRejected(store)
    expect(failure.reason).toBe('insufficient_battery_reserve')
    expect(failure.minReturnChargePct).toBeGreaterThan(15)
    expect(failure.minReturnChargePct).toBeLessThanOrEqual(100)
    store.applyReplanRecovery()
    const state = store.getState()
    expect(state).toMatchObject({ replanError: null, isDirty: false, playback: { currentTimeSec: 10, isPlaying: false } })
    expect(state.drones.find(d => d.id === 'K02')!.initialChargePct).toBe(failure.minReturnChargePct)
    for (const plan of [state.kestrelPlan, state.greedyPlan]) {
      expect(plan.dronePlans.K02.returnChargePct).toBeGreaterThanOrEqual(15)
      expect(plan.dronePlans.K02.segments.at(-1)?.kind).toBe('return')
    }
    store.setPlaying(true)
    expect(store.getState().playback.isPlaying).toBe(true)
  })

  it.each(['closure', 'battery'])('discards all pending edits after a %s failure at the current time', cause => {
    const store = atTenSeconds()
    const snapshot = store.getState().committedSnapshot!
    expect(snapshot.currentTimeSec).toBe(0)
    store.addTaskAt({ x: 8, y: 17 })
    if (cause === 'closure') blockDepot(store)
    else store.setDroneBattery('K02', 15)
    expectRejected(store)
    store.discardPendingEdits()
    const state = store.getState()
    expect(state).toMatchObject({ isDirty: false, dirtyHints: [], replanError: null, selectedEntity: null,
      playback: { currentTimeSec: 10, isPlaying: false } })
    expect(state.tasks).toEqual(snapshot.tasks)
    expect(state.drones).toEqual(snapshot.drones)
    expect(state.noFlyZones).toEqual(snapshot.noFlyZones)
  })

  it('preserves the latest successful edits and comparison history across a rejected replan', () => {
    const store = atTenSeconds()
    store.cycleTaskPriority('hw-pump')
    store.replanFleet()
    const committed = store.getState()
    store.removeTask('hw-pump')
    store.setDroneBattery('K02', 15)
    expectRejected(store)
    store.discardPendingEdits()
    expect(store.getState().tasks).toEqual(committed.tasks)
    expect(store.getState().beforePlan).toBe(committed.beforePlan)
    expect(store.getState().beforeGreedyPlan).toBe(committed.beforeGreedyPlan)
  })

  it('keeps the rejection through unrelated edits and clears it when K02 charge changes', () => {
    const store = atTenSeconds()
    store.setDroneBattery('K02', 15)
    const failure = expectRejected(store)
    store.setDroneBattery('K01', 89)
    store.cycleTaskPriority('hw-school')
    expect(store.getState().replanError).toBe(failure)
    store.setDroneBattery('K02', 95)
    store.setPlaying(true)
    expect(store.getState()).toMatchObject({ replanError: null, isDirty: true, playback: { isPlaying: false } })
  })

  it('clears rejection on zone changes, reset and scenario switch', () => {
    const store = atTenSeconds()
    const id = blockDepot(store)
    expectRejected(store)
    store.toggleNoFlyZone(id)
    expect(store.getState().replanError).toBeNull()
    store.toggleNoFlyZone(id)
    expectRejected(store)
    store.removeNoFlyZone(id)
    expect(store.getState().replanError).toBeNull()
    blockDepot(store)
    expectRejected(store)
    store.resetScenario()
    expect(store.getState()).toMatchObject({ replanError: null, committedSnapshot: { currentTimeSec: 0 } })
    store.scrubTo(10)
    blockDepot(store)
    expectRejected(store)
    store.selectScenario('squall')
    expect(store.getState()).toMatchObject({ replanError: null, committedSnapshot: { tasks: SCENARIOS[2].tasks } })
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
