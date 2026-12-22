import type { MissionTask, ScenarioPreset } from '../types/kestrel';

export interface PracticeStop extends MissionTask {
  model: 'water-tower' | 'greenhouse' | 'solar' | 'depot' | 'boat-depot' | 'lookout';
  description: string;
}

export const PRACTICE_STOPS: Record<ScenarioPreset['id'], readonly PracticeStop[]> = {
  highwater: [
    {
      id: 'hw-water-tower', name: 'Water tower', coord: { x: 9, y: 2 }, priority: 'P3',
      requiredSensor: 'optical', model: 'water-tower',
      description: 'Inspect the tank, ladder, and support legs above the floodplain.',
    },
    {
      id: 'hw-greenhouses', name: 'Market greenhouses', coord: { x: 8, y: 21 }, priority: 'P3',
      requiredSensor: 'optical', model: 'greenhouse',
      description: 'Survey the roofs and entrances of the greenhouses at the south edge of town.',
    },
    {
      id: 'hw-solar', name: 'East solar yard', coord: { x: 32, y: 14 }, priority: 'P3',
      requiredSensor: 'thermal', model: 'solar',
      description: 'Scan the panel banks and inverter shed for hot spots.',
    },
  ],
  dambreach: [
    {
      id: 'db-depot', name: 'Maintenance depot', coord: { x: 7, y: 6 }, priority: 'P3',
      requiredSensor: 'optical', model: 'depot',
      description: 'Check the equipment bays and service access road north of the dam.',
    },
    {
      id: 'db-lookout', name: 'Valley lookout', coord: { x: 32, y: 2 }, priority: 'P3',
      requiredSensor: 'lidar', model: 'lookout',
      description: 'Survey the raised viewing deck and its approach on the hillside.',
    },
    {
      id: 'db-water-tower', name: 'Reserve water tower', coord: { x: 13, y: 21 }, priority: 'P3',
      requiredSensor: 'optical', model: 'water-tower',
      description: 'Check the reservoir tank and the ground around its supports.',
    },
  ],
  squall: [
    {
      id: 'sq-lookout', name: 'Coast watchtower', coord: { x: 22, y: 2 }, priority: 'P3',
      requiredSensor: 'optical', model: 'lookout',
      description: 'Inspect the sheltered observation deck overlooking the bay.',
    },
    {
      id: 'sq-depot', name: 'Rescue boat depot', coord: { x: 22, y: 21 }, priority: 'P3',
      requiredSensor: 'optical', model: 'boat-depot',
      description: 'Check the rescue boat staging bay and the loading area.',
    },
    {
      id: 'sq-solar', name: 'Harbor solar yard', coord: { x: 7, y: 21 }, priority: 'P3',
      requiredSensor: 'thermal', model: 'solar',
      description: 'Scan the harbor’s backup solar panels and power cabinet.',
    },
  ],
};

export function findPracticeStop(scenarioId: ScenarioPreset['id'], id: string) {
  return PRACTICE_STOPS[scenarioId].find(stop => stop.id === id);
}
