import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE_M,
  GRID_COLS,
  GRID_ROWS,
  MIN_RETURN_RESERVE_RATIO,
  SCAN_DWELL_SEC,
} from '../../config/constants';
import type { DroneId, DroneSpec, GridCoord, ScenarioPreset } from '../../types/kestrel';
import { SCENARIOS } from '../scenarios';

function scenarioById(id: ScenarioPreset['id']) {
  const scenario = SCENARIOS.find((preset) => preset.id === id);
  if (!scenario) throw new Error(`Missing scenario: ${id}`);
  return scenario;
}

function droneById(scenario: ScenarioPreset, id: DroneId) {
  const drone = scenario.drones.find((spec) => spec.id === id);
  if (!drone) throw new Error(`Missing drone: ${scenario.id}/${id}`);
  return drone;
}

function taskCoord(scenario: ScenarioPreset, id: string) {
  const task = scenario.tasks.find((site) => site.id === id);
  if (!task) throw new Error(`Missing task: ${scenario.id}/${id}`);
  return task.coord;
}

function expectInGrid({ x, y }: GridCoord) {
  expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x).toBeLessThan(GRID_COLS);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y).toBeLessThan(GRID_ROWS);
}

function manhattanCells(from: GridCoord, to: GridCoord) {
  return Math.abs(from.x - to.x) + Math.abs(from.y - to.y);
}

function travelSec(drone: DroneSpec, from: GridCoord, to: GridCoord) {
  return (manhattanCells(from, to) * CELL_SIZE_M) / drone.speedMs;
}

function roundTripWh(drone: DroneSpec, site: GridCoord) {
  const roundTripKm = (2 * manhattanCells(drone.depot, site) * CELL_SIZE_M) / 1000;
  return roundTripKm * drone.burnWhPerKm + drone.scanWh;
}

function usableWh(drone: DroneSpec, chargePct: number) {
  return drone.batteryWh * (chargePct / 100 - MIN_RETURN_RESERVE_RATIO);
}

describe('scenario presets', () => {
  it('includes all three presets and 19 initial tasks plus Clinic', () => {
    expect(SCENARIOS.map(({ id, tasks }) => [id, tasks.length])).toEqual([
      ['highwater', 6],
      ['dambreach', 7],
      ['squall', 6],
    ]);
    expect(scenarioById('highwater').quickDemoAction?.addTask?.id).toBe('hw-clinic');
  });

  describe.each(SCENARIOS)('$title', (scenario) => {
    it('keeps depots, tasks, and closures inside the grid and initial sites outside active closures', () => {
      const initialSites = [
        ...scenario.drones.map(({ depot }) => depot),
        ...scenario.tasks.map(({ coord }) => coord),
      ];
      const demoTask = scenario.quickDemoAction?.addTask;
      for (const site of initialSites) {
        expectInGrid(site);
      }
      if (demoTask) expectInGrid(demoTask.coord);

      const demoZone = scenario.quickDemoAction?.addZone;
      const zones = demoZone ? [...scenario.noFlyZones, demoZone] : scenario.noFlyZones;
      for (const zone of zones) {
        expectInGrid({ x: zone.xMin, y: zone.yMin });
        expectInGrid({ x: zone.xMax, y: zone.yMax });
        expect(zone.xMin).toBeLessThanOrEqual(zone.xMax);
        expect(zone.yMin).toBeLessThanOrEqual(zone.yMax);
      }

      for (const { x, y } of initialSites) {
        expect(scenario.noFlyZones.some((zone) =>
          zone.active && x >= zone.xMin && x <= zone.xMax && y >= zone.yMin && y <= zone.yMax,
        )).toBe(false);
      }
    });

    it('covers every required sensor and reserves thermal for K01', () => {
      expect(scenario.drones.map(({ id }) => id)).toEqual(['K01', 'K02', 'K03', 'K04']);
      expect(scenario.drones.filter(({ sensors }) => sensors.includes('thermal')).map(({ id }) => id))
        .toEqual(['K01']);

      const demoTask = scenario.quickDemoAction?.addTask;
      const tasks = demoTask ? [...scenario.tasks, demoTask] : scenario.tasks;
      for (const task of tasks) {
        expect(scenario.drones.some(({ sensors }) => sensors.includes(task.requiredSensor)), task.id)
          .toBe(true);
      }
    });
  });

  it('reproduces the Highwater clinic, school, and pump house arrivals', () => {
    const scenario = scenarioById('highwater');
    const thermal = droneById(scenario, 'K01');
    const optical = droneById(scenario, 'K02');
    const clinic = scenario.quickDemoAction?.addTask;
    if (!clinic) throw new Error('Missing Highwater clinic call');
    const levee = taskCoord(scenario, 'hw-levee');
    const school = taskCoord(scenario, 'hw-school');
    const pump = taskCoord(scenario, 'hw-pump');
    const culvert = taskCoord(scenario, 'hw-culvert');

    expect(manhattanCells(thermal.depot, clinic.coord)).toBe(13);
    expect(travelSec(thermal, thermal.depot, clinic.coord)).toBe(130);

    const leveeLeg = travelSec(optical, optical.depot, levee);
    const schoolLeg = travelSec(optical, levee, school);
    const schoolArrival = leveeLeg + SCAN_DWELL_SEC + schoolLeg;
    expect([leveeLeg, SCAN_DWELL_SEC, schoolLeg, schoolArrival]).toEqual([80, 30, 160, 270]);

    expect(manhattanCells(school, pump)).toBe(15);
    const pumpLeg = travelSec(optical, school, pump);
    expect(pumpLeg).toBe(120);
    expect(schoolArrival + SCAN_DWELL_SEC + pumpLeg).toBe(420);

    const culvertLeg = travelSec(thermal, thermal.depot, culvert);
    const priorPumpLeg = travelSec(thermal, culvert, pump);
    expect([culvertLeg, priorPumpLeg]).toEqual([50, 260]);
    expect(culvertLeg + SCAN_DWELL_SEC + priorPumpLeg).toBe(340);
  });

  it('places K01 and K03 at the Dam breach crossing at 100 seconds', () => {
    const scenario = scenarioById('dambreach');
    const thermal = droneById(scenario, 'K01');
    const lidar = droneById(scenario, 'K03');
    const crossing = { x: 18, y: 14 };

    expect(travelSec(thermal, thermal.depot, crossing)).toBe(100);
    expect(travelSec(lidar, lidar.depot, crossing)).toBe(100);
  });

  it('keeps the West jetty within K02 reserve after the Squall line battery drain', () => {
    const scenario = scenarioById('squall');
    const optical = droneById(scenario, 'K02');
    const drain = scenario.quickDemoAction?.drainDrone;
    if (!drain) throw new Error('Missing Squall line battery drain');

    expect(optical.initialChargePct).toBe(75);
    expect(drain).toEqual({ droneId: 'K02', chargePct: 32 });
    const initialBudget = usableWh(optical, optical.initialChargePct);
    const drainedBudget = usableWh(optical, drain.chargePct);
    const ferryEnergy = roundTripWh(optical, taskCoord(scenario, 'sq-ferry'));
    const jettyEnergy = roundTripWh(optical, taskCoord(scenario, 'sq-jetty'));

    expect(initialBudget).toBeCloseTo(120);
    expect(drainedBudget).toBeCloseTo(34);
    expect(ferryEnergy).toBeCloseTo(57);
    expect(jettyEnergy).toBeCloseTo(24);
    expect(ferryEnergy).toBeLessThanOrEqual(initialBudget);
    expect(ferryEnergy).toBeGreaterThan(drainedBudget);
    expect(jettyEnergy).toBeLessThanOrEqual(drainedBudget);
  });
});
