import { canSee } from './sensing';
import { SENSE_EVERY_STEPS, STEPS_PER_SECOND, TRACK_LOST_STEPS } from './rules';
import { inFan } from './sector';
import type { FanNumber, Vec3 } from './types';
import { emit, now } from './world';
import type { Defence, Threat, World } from './world';

/** Between two fans: the coming one is not on yet. */
export function changingFans(world: World, unit: Defence): boolean {
  return unit.fans !== null && world.step < unit.fanReadyStep;
}

/** Whether the point lies where the unit looks: all round, or in the fan that is on. A unit changing fans looks nowhere. */
export function looksAt(world: World, unit: Defence, point: Vec3): boolean {
  if (!unit.fans) return true;
  return !changingFans(world, unit) && inFan(unit.fans[unit.fan === 2 ? 1 : 0], point);
}

function sees(world: World, sensor: Defence, threat: Threat): boolean {
  if (!sensor.alive || !looksAt(world, sensor, threat.vec)) return false;
  return canSee(sensor.mast, threat.vec, sensor.spec.sensorKm * 1000, world.terrain);
}

/** Starts the change to the other fan. One taken back at the same step leaves things as they were before it. */
export function switchFan(world: World, unit: Defence, fan: FanNumber): void {
  if (!unit.fans || !unit.alive || unit.fan === null || unit.fan === fan) return;
  const last = unit.lastSwitch;
  if (last && last.step === world.step && last.before.fan === fan) {
    unit.fan = last.before.fan;
    unit.fanReadyStep = last.before.readyStep;
    unit.lastSwitch = null;
    return;
  }
  unit.lastSwitch = { step: world.step, before: { fan: unit.fan, readyStep: unit.fanReadyStep } };
  unit.fan = fan;
  unit.fanReadyStep = world.step + Math.round(unit.spec.fanSwitchS * STEPS_PER_SECOND);
}

function findSensor(world: World, threat: Threat): Defence | null {
  const last = threat.lastSensor;
  if (last && sees(world, last, threat)) return last;
  for (const sensor of world.defences) {
    if (sensor !== last && sees(world, sensor, threat)) return sensor;
  }
  return null;
}

function checkThreat(world: World, threat: Threat): void {
  const sensor = findSensor(world, threat);
  const ref = { time: now(world), threatId: threat.id, kind: threat.kind, pos: threat.pos };
  if (sensor) {
    threat.lastSensor = sensor;
    threat.lastSeenStep = world.step;
    threat.seen = true;
    if (!threat.everSeen) {
      threat.everSeen = true;
      emit(world, { type: 'detected', ...ref, defenceId: sensor.id });
    }
  } else if (threat.seen && world.step - threat.lastSeenStep >= TRACK_LOST_STEPS) {
    threat.seen = false;
    emit(world, { type: 'trackLost', ...ref });
  }
}

/** Each threat is checked twice a second, staggered by its id. */
export function senseThreats(world: World): void {
  for (const threat of world.threats) {
    if ((world.step + threat.id) % SENSE_EVERY_STEPS === 0) checkThreat(world, threat);
  }
}
