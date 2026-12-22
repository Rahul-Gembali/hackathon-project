import { PALETTE } from '../config/constants';
import type { DroneId, DroneSpec, ScenarioPreset } from '../types/kestrel';

const DRONE_TEMPLATES: Record<DroneId, Omit<DroneSpec, 'depot' | 'initialChargePct'>> = {
  K01: {
    id: 'K01', label: 'Thermal Scout', color: PALETTE.drones.K01,
    speedMs: 10, batteryWh: 220, burnWhPerKm: 22, scanWh: 4,
    sensors: ['thermal', 'optical'],
  },
  K02: {
    id: 'K02', label: 'Rapid Optical', color: PALETTE.drones.K02,
    speedMs: 12.5, batteryWh: 200, burnWhPerKm: 15, scanWh: 3,
    sensors: ['optical'],
  },
  K03: {
    id: 'K03', label: 'Heavy LiDAR', color: PALETTE.drones.K03,
    speedMs: 8, batteryWh: 280, burnWhPerKm: 26, scanWh: 5,
    sensors: ['lidar', 'optical'],
  },
  K04: {
    id: 'K04', label: 'Endurance Relay', color: PALETTE.drones.K04,
    speedMs: 9, batteryWh: 340, burnWhPerKm: 18, scanWh: 3,
    sensors: ['optical', 'relay'],
  },
};

function createDrone(id: DroneId, depot: DroneSpec['depot'], initialChargePct: number): DroneSpec {
  const template = DRONE_TEMPLATES[id];
  return { ...template, depot, initialChargePct, sensors: [...template.sensors] };
}

export const SCENARIOS: ScenarioPreset[] = [
  {
    id: 'highwater',
    code: '01 HIGHWATER',
    title: 'Highwater',
    subtitle: 'Flood inspections along the river',
    riverPolygon: [
      { x: 14, y: 0 }, { x: 19, y: 0 }, { x: 21, y: 7 }, { x: 19, y: 15 },
      { x: 16, y: 23 }, { x: 12, y: 23 }, { x: 15, y: 14 }, { x: 16, y: 6 },
    ],
    contourPolylines: [
      [{ x: 0, y: 4 }, { x: 4, y: 3 }, { x: 8, y: 2 }, { x: 11, y: 0 }],
      [{ x: 0, y: 13 }, { x: 4, y: 12 }, { x: 7, y: 9 }, { x: 11, y: 8 }, { x: 13, y: 5 }],
      [{ x: 23, y: 23 }, { x: 25, y: 20 }, { x: 29, y: 19 }, { x: 32, y: 20 }, { x: 35, y: 19 }],
    ],
    drones: [
      createDrone('K01', { x: 5, y: 7 }, 100),
      createDrone('K02', { x: 5, y: 19 }, 100),
      createDrone('K03', { x: 3, y: 12 }, 92),
      createDrone('K04', { x: 3, y: 21 }, 95),
    ],
    tasks: [
      { id: 'hw-culvert', name: 'North culvert', coord: { x: 3, y: 4 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'hw-pump', name: 'Pump house', coord: { x: 28, y: 3 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'hw-levee', name: 'South levee', coord: { x: 11, y: 15 }, priority: 'P1', requiredSensor: 'optical' },
      { id: 'hw-school', name: 'School', coord: { x: 28, y: 18 }, priority: 'P1', requiredSensor: 'optical' },
      { id: 'hw-spillway', name: 'Dam spillway', coord: { x: 14, y: 11 }, priority: 'P1', requiredSensor: 'lidar' },
      { id: 'hw-relay', name: 'East relay mast', coord: { x: 25, y: 22 }, priority: 'P1', requiredSensor: 'relay' },
    ],
    noFlyZones: [],
    quickDemoNote: 'Add the clinic call and helicopter closure to see K01 take the clinic and K02 take the pump house.',
    quickDemoAction: {
      label: 'Run clinic call',
      addTask: { id: 'hw-clinic', name: 'Clinic', coord: { x: 8, y: 17 }, priority: 'P1', requiredSensor: 'thermal' },
      addZone: { id: 'nfz-heli', label: 'Helicopter rescue', xMin: 15, yMin: 1, xMax: 20, yMax: 10, active: true },
    },
  },
  {
    id: 'dambreach',
    code: '02 DAM BREACH',
    title: 'Dam breach',
    subtitle: 'Inspections around the dam and spillway',
    riverPolygon: [
      { x: 0, y: 10 }, { x: 12, y: 11 }, { x: 22, y: 12 }, { x: 35, y: 16 },
      { x: 35, y: 19 }, { x: 21, y: 16 }, { x: 11, y: 15 }, { x: 0, y: 14 },
    ],
    contourPolylines: [
      [{ x: 0, y: 3 }, { x: 6, y: 4 }, { x: 13, y: 3 }, { x: 19, y: 1 }],
      [{ x: 23, y: 4 }, { x: 27, y: 3 }, { x: 31, y: 4 }, { x: 35, y: 7 }],
      [{ x: 0, y: 19 }, { x: 7, y: 18 }, { x: 14, y: 19 }, { x: 21, y: 21 }, { x: 28, y: 23 }],
    ],
    drones: [
      createDrone('K01', { x: 8, y: 14 }, 95),
      createDrone('K02', { x: 6, y: 4 }, 90),
      createDrone('K03', { x: 18, y: 22 }, 92),
      createDrone('K04', { x: 30, y: 19 }, 94),
    ],
    tasks: [
      { id: 'db-intake', name: 'Turbine intake', coord: { x: 28, y: 14 }, priority: 'P1', requiredSensor: 'thermal' },
      { id: 'db-crest', name: 'North dam crest', coord: { x: 18, y: 6 }, priority: 'P1', requiredSensor: 'lidar' },
      { id: 'db-bridge', name: 'Upper flood bridge', coord: { x: 20, y: 4 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'db-switchyard', name: 'Switchyard', coord: { x: 12, y: 5 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'db-shelter', name: 'Hilltop shelter', coord: { x: 31, y: 8 }, priority: 'P1', requiredSensor: 'relay' },
      { id: 'db-riverbank', name: 'Lower riverbank', coord: { x: 26, y: 20 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'db-gauge', name: 'Silt gauge post', coord: { x: 9, y: 20 }, priority: 'P3', requiredSensor: 'optical' },
    ],
    noFlyZones: [
      { id: 'nfz-spray', label: 'Spillway spray', xMin: 22, yMin: 8, xMax: 25, yMax: 12, active: true },
    ],
    quickDemoNote: 'Scrub to 100 seconds to see where the initial K01 and K03 paths meet.',
  },
  {
    id: 'squall',
    code: '03 SQUALL LINE',
    title: 'Squall line',
    subtitle: 'Coastal inspections around an active storm cell',
    riverPolygon: [
      { x: 25, y: 0 }, { x: 35, y: 0 }, { x: 35, y: 23 }, { x: 27, y: 23 },
      { x: 29, y: 15 }, { x: 27, y: 8 },
    ],
    contourPolylines: [
      [{ x: 7, y: 0 }, { x: 9, y: 4 }, { x: 8, y: 9 }, { x: 10, y: 14 }, { x: 9, y: 19 }, { x: 11, y: 23 }],
      [{ x: 13, y: 0 }, { x: 15, y: 5 }, { x: 14, y: 10 }, { x: 16, y: 15 }, { x: 15, y: 20 }, { x: 17, y: 23 }],
      [{ x: 19, y: 0 }, { x: 21, y: 5 }, { x: 20, y: 10 }, { x: 23, y: 15 }, { x: 21, y: 20 }, { x: 23, y: 23 }],
    ],
    drones: [
      createDrone('K01', { x: 5, y: 5 }, 88),
      createDrone('K02', { x: 10, y: 18 }, 75),
      createDrone('K03', { x: 6, y: 12 }, 85),
      createDrone('K04', { x: 14, y: 21 }, 96),
    ],
    tasks: [
      { id: 'sq-ferry', name: 'Ferry landing', coord: { x: 28, y: 18 }, priority: 'P1', requiredSensor: 'optical' },
      { id: 'sq-jetty', name: 'West jetty', coord: { x: 14, y: 15 }, priority: 'P2', requiredSensor: 'optical' },
      { id: 'sq-trawler', name: 'Stranded trawler', coord: { x: 24, y: 6 }, priority: 'P1', requiredSensor: 'thermal' },
      { id: 'sq-seawall', name: 'Breakwater breach', coord: { x: 13, y: 10 }, priority: 'P1', requiredSensor: 'lidar' },
      { id: 'sq-beacon', name: 'Harbor radio mast', coord: { x: 29, y: 12 }, priority: 'P1', requiredSensor: 'relay' },
      { id: 'sq-fuel', name: 'Coastal fuel yard', coord: { x: 9, y: 6 }, priority: 'P3', requiredSensor: 'optical' },
    ],
    noFlyZones: [
      { id: 'nfz-squall', label: 'Squall cell', xMin: 17, yMin: 8, xMax: 22, yMax: 14, active: true },
    ],
    quickDemoNote: 'Drain K02 to 32% to see K04 take over the ferry landing.',
    quickDemoAction: {
      label: 'Drain K02 to 32%',
      drainDrone: { droneId: 'K02', chargePct: 32 },
    },
  },
];
