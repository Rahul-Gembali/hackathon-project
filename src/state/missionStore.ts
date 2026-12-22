import { useSyncExternalStore } from 'react'
import { GRID_COLS, GRID_ROWS, SCAN_DWELL_SEC } from '../config/constants'
import { findPracticeStop } from '../data/practiceStops'
import { SCENARIOS } from '../data/scenarios'
import { chargePctAtTime } from '../engine/scoring'
import { ReplanInfeasibleError, solveMission, type ReplanFailure, type SolveMissionInput } from '../engine/solver'
import type { DroneId, DroneSpec, GridCoord, MissionPlanResult, MissionTask, NoFlyZone,
  PlannerMode, ScenarioPreset, SensorType, TaskPriority } from '../types/kestrel'
import { computePlanDiff } from './diff'

type ScenarioId = ScenarioPreset['id']
type Tool = 'inspect' | 'add_task' | 'block_zone' | 'battery'
type TaskDraft = { priority: TaskPriority; requiredSensor: SensorType; name: string }
type SelectedEntity = { kind: 'drone'; id: DroneId } |
  { kind: 'task' | 'conflict' | 'zone'; id: string } | null
type PlaybackSpeed = 1 | 5 | 10
type ZoneRect = Pick<NoFlyZone, 'xMin' | 'xMax' | 'yMin' | 'yMax'> & { label?: string }
type CommittedSnapshot = Pick<SolveMissionInput, 'drones' | 'tasks' | 'noFlyZones'> & { currentTimeSec: number }

export interface MissionStoreState {
  scenarioId: ScenarioId
  scenario: ScenarioPreset
  drones: DroneSpec[]
  tasks: MissionTask[]
  noFlyZones: NoFlyZone[]
  activeMode: PlannerMode
  showBeforeAfter: boolean
  activeTool: Tool
  taskDraft: TaskDraft
  selectedEntity: SelectedEntity
  isDrawerOpen: boolean
  isDirty: boolean
  dirtyHints: string[]
  replanError: ReplanFailure | null
  committedSnapshot: CommittedSnapshot | null
  pendingChargePct: Partial<Record<DroneId, number>>
  kestrelPlan: MissionPlanResult
  greedyPlan: MissionPlanResult
  beforePlan: MissionPlanResult | null
  beforeGreedyPlan: MissionPlanResult | null
  planRevision: number
  playback: { isPlaying: boolean; currentTimeSec: number; speedMultiplier: PlaybackSpeed }
}

export function getActivePlan(state: MissionStoreState) {
  return state.activeMode === 'kestrel' ? state.kestrelPlan : state.greedyPlan
}

export function getDroneChargePct(state: MissionStoreState, drone: DroneSpec): number {
  return state.pendingChargePct[drone.id] ??
    chargePctAtTime(drone, getActivePlan(state).dronePlans[drone.id], state.playback.currentTimeSec)
}

export function getPriorPlanForActiveMode(state: MissionStoreState) {
  return state.activeMode === 'kestrel' ? state.beforePlan : state.beforeGreedyPlan
}

export function getActiveDiff(state: MissionStoreState) {
  return computePlanDiff(state.tasks, getPriorPlanForActiveMode(state), getActivePlan(state))
}

export function getCompletedTaskIdsAtTime(plan: MissionPlanResult, t: number): Set<string> {
  return new Set(Object.entries(plan.taskArrivalMap)
    .filter(([, arrival]) => arrival && arrival.arrivalSec + SCAN_DWELL_SEC <= t)
    .map(([id]) => id))
}

function solveBoth(input: Omit<SolveMissionInput, 'mode'>) {
  return {
    kestrelPlan: solveMission({ ...input, mode: 'kestrel' }),
    greedyPlan: solveMission({ ...input, mode: 'greedy' }),
  }
}

function loadScenario(scenarioId: ScenarioId) {
  const scenario = SCENARIOS.find(preset => preset.id === scenarioId)!
  const { drones, tasks, noFlyZones } = structuredClone(scenario)
  return {
    scenarioId, scenario, drones, tasks, noFlyZones,
    ...solveBoth({ drones, tasks, noFlyZones, pauseTimeSec: 0, priorPlan: null }),
    replanError: null,
    pendingChargePct: {},
    committedSnapshot: structuredClone({ drones, tasks, noFlyZones, currentTimeSec: 0 }),
    beforePlan: null, beforeGreedyPlan: null, showBeforeAfter: false, isDirty: false,
    dirtyHints: [], selectedEntity: null, activeTool: 'inspect' as const,
  }
}

const clamp = (value: number, min: number, max: number) =>
  Number.isNaN(value) ? min : Math.min(max, Math.max(min, value))
const gridX = (x: number) => clamp(Math.round(x), 0, GRID_COLS - 1)
const gridY = (y: number) => clamp(Math.round(y), 0, GRID_ROWS - 1)
const nextPriority: Record<TaskPriority, TaskPriority> = { P1: 'P2', P2: 'P3', P3: 'P1' }

export function createMissionStore() {
  let state: MissionStoreState = {
    ...loadScenario('highwater'), activeMode: 'kestrel',
    taskDraft: { priority: 'P1', requiredSensor: 'thermal', name: '' },
    isDrawerOpen: false, planRevision: 0,
    playback: { isPlaying: false, currentTimeSec: 0, speedMultiplier: 5 },
  }
  const listeners = new Set<() => void>()
  let taskNumber = 0
  let zoneNumber = 0

  function update(patch: Partial<MissionStoreState>) {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }

  function setPlayback(patch: Partial<MissionStoreState['playback']>) {
    update({ playback: { ...state.playback, ...patch } })
  }

  function edit(patch: Partial<MissionStoreState>, hint: string) {
    update({ ...patch, isDirty: true, dirtyHints: [...state.dirtyHints, hint],
      playback: { ...state.playback, isPlaying: false } })
  }

  function taskCompleted(taskId: string) {
    const time = state.playback.currentTimeSec
    return getCompletedTaskIdsAtTime(getActivePlan(state), time).has(taskId)
  }

  function selectScenario(id: ScenarioId) {
    const snapshot = loadScenario(id)
    taskNumber = 0
    zoneNumber = 0
    update({ ...snapshot, planRevision: state.planRevision + 1,
      playback: { ...state.playback, currentTimeSec: 0, isPlaying: false } })
  }

  function resetScenario() {
    selectScenario(state.scenarioId)
  }

  function setTaskPriority(taskId: string, priority: TaskPriority) {
    const task = state.tasks.find(item => item.id === taskId)
    if (!task || task.priority === priority || taskCompleted(taskId)) return
    edit({ tasks: state.tasks.map(item => item.id === taskId ? { ...item, priority } : item) },
      `Changed ${task.name} priority to ${priority}`)
  }

  function setDroneBattery(droneId: DroneId, chargePct: number) {
    const drone = state.drones.find(item => item.id === droneId)
    const pct = clamp(Math.round(chargePct), 15, 100)
    if (!drone || Math.abs(getDroneChargePct(state, drone) - pct) < 1e-8) return
    edit({ drones: state.drones.map(item => item.id === droneId ? { ...item, initialChargePct: pct } : item),
      pendingChargePct: { ...state.pendingChargePct, [droneId]: pct },
      replanError: state.replanError?.droneId === droneId ? null : state.replanError },
      `Set ${droneId} battery to ${pct}%`)
  }

  function replanFleet() {
    const { drones, tasks, noFlyZones, kestrelPlan, greedyPlan, playback } = state
    const pauseTimeSec = playback.currentTimeSec
    let plans: ReturnType<typeof solveBoth>
    try {
      // Give both planners the same flight history and charge readings from the displayed plan.
      plans = solveBoth({ drones, tasks, noFlyZones, pauseTimeSec,
        priorPlan: getActivePlan(state), chargeOverridesPct: state.pendingChargePct })
    } catch (error) {
      if (!(error instanceof ReplanInfeasibleError)) throw error
      update({ replanError: error.failure, isDirty: true, playback: { ...playback, isPlaying: false } })
      return
    }
    const lastReturnSec = getActivePlan({ ...state, ...plans }).metrics.lastReturnSec
    const currentTimeSec = clamp(pauseTimeSec, 0, lastReturnSec)
    update({
      ...plans, beforePlan: kestrelPlan, beforeGreedyPlan: greedyPlan,
      replanError: null, pendingChargePct: {},
      committedSnapshot: structuredClone({ drones, tasks, noFlyZones, currentTimeSec }),
      isDirty: false, dirtyHints: [], showBeforeAfter: true, planRevision: state.planRevision + 1,
      playback: { ...playback, isPlaying: false, currentTimeSec },
    })
  }

  function discardPendingEdits() {
    if (!state.committedSnapshot) return
    const { drones, tasks, noFlyZones } = structuredClone(state.committedSnapshot)
    const currentTimeSec = clamp(state.playback.currentTimeSec, 0, getActivePlan(state).metrics.lastReturnSec)
    update({ drones, tasks, noFlyZones, isDirty: false, dirtyHints: [], pendingChargePct: {}, replanError: null,
      selectedEntity: null, playback: { ...state.playback, isPlaying: false, currentTimeSec } })
  }

  function applyReplanRecovery() {
    const failure = state.replanError
    if (!failure) return
    if (failure.reason === 'blocked_by_closure') {
      if (!failure.blockingZoneIds?.length) return
      const blockers = new Set(failure.blockingZoneIds)
      const noFlyZones = state.noFlyZones.map(zone => blockers.has(zone.id) ? { ...zone, active: false } : zone)
      edit({ noFlyZones, replanError: null }, `Reopened ${failure.droneId} depot`)
    } else {
      if (failure.minReturnChargePct === undefined) return
      setDroneBattery(failure.droneId, failure.minReturnChargePct)
    }
    replanFleet()
  }

  function scrubToConflict(conflictId: string) {
    const conflict = getActivePlan(state).conflicts.find(item => item.id === conflictId)
    if (!conflict) return
    update({ selectedEntity: { kind: 'conflict', id: conflictId },
      playback: { ...state.playback, currentTimeSec: conflict.timeSec, isPlaying: false } })
  }

  function runScenarioProof() {
    resetScenario()
    const demo = state.scenario.quickDemoAction
    if (state.scenarioId === 'highwater' && demo?.addTask && demo.addZone) {
      const task = structuredClone(demo.addTask)
      const zone = { ...demo.addZone }
      edit({ tasks: [...state.tasks, task], selectedEntity: { kind: 'task', id: task.id } },
        `Added ${task.name} (${task.priority} ${task.requiredSensor})`)
      edit({ noFlyZones: [...state.noFlyZones, zone] }, `Blocked ${zone.label}`)
      replanFleet()
    } else if (state.scenarioId === 'squall' && demo?.drainDrone) {
      setDroneBattery(demo.drainDrone.droneId, demo.drainDrone.chargePct)
      replanFleet()
      const ferry = state.tasks.find(task => task.id === 'sq-ferry')
      if (ferry) update({ selectedEntity: { kind: 'task', id: ferry.id } })
    } else if (state.scenarioId === 'dambreach') {
      const conflict = state.kestrelPlan.conflicts.find(item => item.droneA === 'K01' && item.droneB === 'K03')
      if (conflict) {
        if (state.activeMode !== 'kestrel') update({ activeMode: 'kestrel' })
        scrubToConflict(conflict.id)
      }
    }
  }

  const actions = {
    selectScenario, resetScenario, replanFleet, runScenarioProof, setTaskPriority, setDroneBattery, scrubToConflict,
    discardPendingEdits, applyReplanRecovery,
    setPlannerMode: (activeMode: PlannerMode) => update({ activeMode }),
    setShowBeforeAfter: (showBeforeAfter: boolean) => update({ showBeforeAfter }),
    setActiveTool: (activeTool: Tool) => update({ activeTool }),
    setTaskDraft: (partial: Partial<TaskDraft>) => update({ taskDraft: { ...state.taskDraft, ...partial } }),
    selectEntity: (selectedEntity: SelectedEntity) => update({ selectedEntity }),
    setDrawerOpen: (isDrawerOpen: boolean) => update({ isDrawerOpen }),

    addTaskAt(coord: GridCoord, overrides?: Partial<Omit<MissionTask, 'id' | 'coord'>>) {
      const draft = { ...state.taskDraft, ...overrides }
      const number = ++taskNumber
      const task: MissionTask = {
        ...draft, id: `custom-task-${number}`, name: draft.name.trim() || `Site ${number}`,
        coord: { x: gridX(coord.x), y: gridY(coord.y) },
      }
      edit({ tasks: [...state.tasks, task], selectedEntity: { kind: 'task', id: task.id } },
        `Added ${task.name} (${task.priority} ${task.requiredSensor})`)
    },

    addPracticeStop(id: string) {
      const stop = findPracticeStop(state.scenarioId, id)
      if (!stop || state.tasks.some(task => task.id === id)) return
      const { name, priority, requiredSensor, coord } = stop
      const task: MissionTask = { id, name, priority, requiredSensor, coord: { ...coord } }
      edit({ tasks: [...state.tasks, task], selectedEntity: { kind: 'task', id } },
        `Added ${name} (${priority} ${requiredSensor})`)
    },

    cycleTaskPriority(taskId: string) {
      const task = state.tasks.find(item => item.id === taskId)
      if (task) setTaskPriority(taskId, nextPriority[task.priority])
    },

    removeTask(taskId: string) {
      const task = state.tasks.find(item => item.id === taskId)
      if (!task || taskCompleted(taskId)) return
      const selection = state.selectedEntity
      edit({ tasks: state.tasks.filter(item => item.id !== taskId),
        selectedEntity: selection?.kind === 'task' && selection.id === taskId ? null : selection },
        `Removed ${task.name}`)
    },

    addNoFlyZone(rect: ZoneRect) {
      const number = ++zoneNumber
      const x1 = gridX(rect.xMin), x2 = gridX(rect.xMax)
      const y1 = gridY(rect.yMin), y2 = gridY(rect.yMax)
      const zone: NoFlyZone = {
        id: `nfz-custom-${number}`, label: rect.label?.trim() || `Closure ${number}`, active: true,
        xMin: Math.min(x1, x2), xMax: Math.max(x1, x2), yMin: Math.min(y1, y2), yMax: Math.max(y1, y2),
      }
      edit({ noFlyZones: [...state.noFlyZones, zone] }, `Blocked ${zone.label}`)
    },

    toggleNoFlyZone(zoneId: string) {
      const zone = state.noFlyZones.find(item => item.id === zoneId)
      if (!zone) return
      edit({ replanError: null,
        noFlyZones: state.noFlyZones.map(item => item.id === zoneId ? { ...item, active: !item.active } : item) },
        `${zone.active ? 'Reopened' : 'Blocked'} ${zone.label}`)
    },

    removeNoFlyZone(zoneId: string) {
      const zone = state.noFlyZones.find(item => item.id === zoneId)
      if (!zone) return
      const selection = state.selectedEntity
      edit({ replanError: null, noFlyZones: state.noFlyZones.filter(item => item.id !== zoneId),
        selectedEntity: selection?.kind === 'zone' && selection.id === zoneId ? null : selection },
        `Removed closure ${zone.label}`)
    },

    setPlaying(playing: boolean) {
      // Pending edits have no prior-plan indicator yet, so keep the last valid plan paused.
      if (playing && (state.replanError || state.isDirty)) return
      const end = getActivePlan(state).metrics.lastReturnSec
      const currentTimeSec = playing && state.playback.currentTimeSec >= end ? 0 : state.playback.currentTimeSec
      setPlayback({ isPlaying: playing && end > 0, currentTimeSec })
    },
    setPlaybackSpeed: (speedMultiplier: PlaybackSpeed) => setPlayback({ speedMultiplier }),

    scrubTo(timeSec: number) {
      setPlayback({ currentTimeSec: clamp(timeSec, 0, getActivePlan(state).metrics.lastReturnSec) })
    },

    tickPlayback(deltaRealSec: number) {
      if (!state.playback.isPlaying || !(deltaRealSec > 0)) return
      const end = getActivePlan(state).metrics.lastReturnSec
      const currentTimeSec = Math.min(end, state.playback.currentTimeSec + deltaRealSec * state.playback.speedMultiplier)
      setPlayback({ currentTimeSec, isPlaying: currentTimeSec < end })
    },
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    ...actions,
  }
}

export const missionStore = createMissionStore()

export function useMissionStore<T>(selector: (state: MissionStoreState) => T): T {
  const state = useSyncExternalStore(missionStore.subscribe, missionStore.getState, missionStore.getState)
  return selector(state)
}
