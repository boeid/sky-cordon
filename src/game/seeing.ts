import { canSee } from './sensing';
import { SENSE_EVERY_STEPS, TRACK_LOST_STEPS } from './rules';
import { inFan } from './sector';
import { emit, now } from './world';
import type { Defence, Threat, World } from './world';

function sees(world: World, sensor: Defence, threat: Threat): boolean {
  if (!sensor.alive || (sensor.fan && !inFan(sensor.fan, threat.vec))) return false;
  return canSee(sensor.mast, threat.vec, sensor.spec.sensorKm * 1000, world.terrain);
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
