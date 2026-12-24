import { FAN_SWITCH_S, SENSOR_MAST_M } from './rules';
import type { Catalog, Scenario } from './types';

const DEFENCE_HP = 60;
/** The highest value a player can enter; far above any apex a rocket can reach. */
const NO_APEX_LIMIT_KM = 20_000;
/** Every missile battery: how many missiles there are, and how many may fly at once. */
const LOAD = { launchers: 4, ammo: 4, channels: 8 } as const;
const base = { hp: DEFENCE_HP, mastM: SENSOR_MAST_M, sectorDeg: 360, fanSwitchS: FAN_SWITCH_S } as const;

/**
 * Invented gameplay balance values. Speeds are m/s; the drone, cruise and ballistic
 * speeds are written from the km/h the player reads.
 */
export const DEFAULT_CATALOG: Catalog = {
  sites: {
    city: { name: 'City', hp: 100 },
    airfield: { name: 'Airfield', hp: 150 },
    power: { name: 'Power station', hp: 80 },
    harbour: { name: 'Harbour', hp: 120 },
    refinery: { name: 'Oil refinery', hp: 90 },
  },
  defences: {
    radar: { ...base, name: 'Radar station', sensorKm: 300, cost: 2, weapon: null },
    longRange: {
      ...base,
      name: 'Long-range battery',
      sensorKm: 160,
      sectorDeg: 120,
      cost: 6,
      weapon: {
        type: 'missile', rangeKm: 120, minTargetKm: 0.05, maxTargetKm: 30,
        speed: 1700, turnDegS: 25, reloadS: 5, ...LOAD,
        hitChance: { ballistic: 0.95, cruise: 0, drone: 0, rocket: 0 },
      },
    },
    highAltitude: {
      ...base,
      name: 'High-altitude battery',
      sensorKm: 250,
      sectorDeg: 120,
      cost: 7,
      weapon: {
        type: 'missile', rangeKm: 150, minTargetKm: 20, maxTargetKm: 150,
        speed: 2500, turnDegS: 20, reloadS: 6, ...LOAD,
        hitChance: { ballistic: 0.75, cruise: 0, drone: 0, rocket: 0 },
      },
    },
    mediumRange: {
      ...base,
      name: 'Medium-range battery',
      sensorKm: 80,
      cost: 4,
      weapon: {
        type: 'missile', rangeKm: 40, minTargetKm: 0.03, maxTargetKm: 20,
        speed: 1100, turnDegS: 35, reloadS: 3, ...LOAD,
        hitChance: { ballistic: 0.2, cruise: 0.8, drone: 0.8, rocket: 0.35 },
      },
    },
    shortRange: {
      ...base,
      name: 'Short-range battery',
      sensorKm: 25,
      cost: 2,
      weapon: {
        type: 'missile', rangeKm: 10, minTargetKm: 0, maxTargetKm: 6,
        speed: 750, turnDegS: 60, reloadS: 2, ...LOAD,
        hitChance: { ballistic: 0, cruise: 0.7, drone: 0.85, rocket: 0.55 },
      },
    },
    gun: {
      ...base,
      name: 'Gun battery',
      sensorKm: 8,
      cost: 1,
      weapon: {
        type: 'gun', rangeKm: 3, minTargetKm: 0, maxTargetKm: 3,
        reloadS: 1, ammo: 80, channels: 1,
        hitChance: { ballistic: 0, cruise: 0.25, drone: 0.5, rocket: 0.3 },
      },
    },
  },
  launchers: {
    ballistic: {
      name: 'Ballistic launcher',
      minReachKm: 80, maxReachKm: 2000, speed: 5500 / 3.6, damage: 60, blastM: 150, maxPerOrder: 8,
      flight: { type: 'arc', apexRatio: 0.22, maxApexKm: 300, scatterM: 0 },
    },
    cruise: {
      name: 'Cruise launcher',
      minReachKm: 30, maxReachKm: 1500, speed: 805 / 3.6, damage: 45, blastM: 80, maxPerOrder: 8,
      flight: { type: 'low', clearanceM: 60, climbRate: 60 },
    },
    drone: {
      name: 'Drone launch site',
      minReachKm: 10, maxReachKm: 1000, speed: 315 / 3.6, damage: 20, blastM: 40, maxPerOrder: 16,
      flight: { type: 'low', clearanceM: 200, climbRate: 15 },
    },
    rocket: {
      name: 'Rocket battery',
      minReachKm: 4, maxReachKm: 60, speed: 550, damage: 15, blastM: 120, maxPerOrder: 24,
      flight: { type: 'arc', apexRatio: 0.25, maxApexKm: NO_APEX_LIMIT_KM, scatterM: 150 },
    },
  },
};

/** The same object as `DEFAULT_CATALOG`, under its earlier name. */
export const CATALOG: Catalog = DEFAULT_CATALOG;

/** Which numbers apply: those given, else the scenario's own, else the defaults. */
export function catalogFor(scenario: Scenario, given?: Catalog): Catalog {
  return given ?? scenario.catalog ?? DEFAULT_CATALOG;
}
