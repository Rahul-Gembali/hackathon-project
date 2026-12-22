export interface GridCoord {
  x: number;
  y: number;
}

export type SensorType = 'thermal' | 'optical' | 'lidar' | 'relay';
export type TaskPriority = 'P1' | 'P2' | 'P3';
export type DroneId = 'K01' | 'K02' | 'K03' | 'K04';
export type PlannerMode = 'kestrel' | 'greedy';

export interface DroneSpec {
  id: DroneId;
  label: string;
  color: string;
  depot: GridCoord;
  speedMs: number;
  batteryWh: number;
  initialChargePct: number;
  burnWhPerKm: number;
  scanWh: number;
  sensors: SensorType[];
}

export interface MissionTask {
  id: string;
  name: string;
  coord: GridCoord;
  priority: TaskPriority;
  requiredSensor: SensorType;
  completedAtSec?: number;
  assignedByFrozen?: DroneId;
}

export interface NoFlyZone {
  id: string;
  label: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  active: boolean;
}

export interface WaypointSegment {
  from: GridCoord;
  to: GridCoord;
  startSec: number;
  endSec: number;
  kind: 'transit' | 'hold' | 'scan' | 'return';
  taskId?: string;
}

export interface BatteryChargeSnapshot {
  timeSec: number;
  remainingWh: number;
  energyUsedWh: number;
}

export interface DronePlan {
  droneId: DroneId;
  taskIds: string[];
  waypoints: GridCoord[];
  segments: WaypointSegment[];
  taskArrivalsSec: Record<string, number>;
  holdSec: number;
  distanceM: number;
  energyUsedWh: number;
  returnChargePct: number;
  chargeSnapshots?: BatteryChargeSnapshot[];
  returnTimeSec: number;
}

export interface ConflictRecord {
  id: string;
  droneA: DroneId;
  droneB: DroneId;
  timeSec: number;
  coord: GridCoord;
  initialSeparationM: number;
  resolvedSeparationM: number;
  resolutionAction: string;
  resolved: boolean;
}

export interface UnassignedTask {
  taskId: string;
  reason:
    | 'no_matching_sensor'
    | 'blocked_by_closure'
    | 'insufficient_battery_reserve'
    | 'unresolvable_conflict';
}

export interface PlanMetrics {
  score: number;
  coverageRatio: number;
  servedCount: number;
  totalTasks: number;
  responsivenessR: number;
  lastReturnSec: number;
  energyUsedWh: number;
  startingWh: number;
  violationsCount: number;
  runtimeMs: number;
}

export interface MissionPlanResult {
  mode: PlannerMode;
  dronePlans: Record<DroneId, DronePlan>;
  unassigned: UnassignedTask[];
  conflicts: ConflictRecord[];
  metrics: PlanMetrics;
  taskArrivalMap: Record<string, { droneId: DroneId; arrivalSec: number } | null>;
}

export interface ScenarioPreset {
  id: 'highwater' | 'dambreach' | 'squall';
  code: string;
  title: string;
  subtitle: string;
  riverPolygon: GridCoord[];
  contourPolylines: GridCoord[][];
  drones: DroneSpec[];
  tasks: MissionTask[];
  noFlyZones: NoFlyZone[];
  quickDemoNote: string;
  quickDemoAction?: {
    label: string;
    addTask?: MissionTask;
    addZone?: NoFlyZone;
    drainDrone?: { droneId: DroneId; chargePct: number };
  };
}
