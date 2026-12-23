import { describe, expect, it } from 'vitest';

import { destination, groundDistance, toVec } from '../../src/game';
import { declutter } from '../../src/scene/game/declutter';
import {
  aboveHorizon,
  approachAngle,
  circlePoints,
  distinctPoints,
  drawHeight,
  enclosingCircle,
  fitRange,
  headingPitchTo,
  screenRotation,
  travelDirection,
} from '../../src/scene/game/geometry';
import { GroundSampler } from '../../src/scene/game/groundSampler';

const xyz = (lon: number, lat: number, h: number) => {
  const [x, y, z] = toVec(lon, lat, h);
  return { x, y, z };
};

describe('drawing above the ground', () => {
  it('lifts only what would sink', () => {
    expect(drawHeight(100, undefined)).toBe(100);
    expect(drawHeight(100, 500, 15)).toBe(515);
    expect(drawHeight(900, 500, 15)).toBe(900);
  });

  it('keeps a limit on ground look-ups per frame and remembers answers', () => {
    let calls = 0;
    let time = 0;
    const sampler = new GroundSampler(() => ++calls * 10, () => time, 2);
    expect(sampler.height(0, 0)).toBe(10);
    expect(sampler.height(0, 0)).toBe(10);
    expect(sampler.height(1, 1)).toBe(20);
    expect(sampler.height(2, 2)).toBeUndefined();
    time = 10_000;
    sampler.beginFrame();
    expect(sampler.height(0, 0)).toBe(30); // stale, so asked again
  });
});

describe('the far side of the globe', () => {
  const camera = xyz(0, 0, 1_000_000);

  it('shows what is in sight and hides what is not', () => {
    expect(aboveHorizon(camera, xyz(0, 0, 0))).toBe(true);
    expect(aboveHorizon(camera, xyz(20, 0, 0))).toBe(true);
    expect(aboveHorizon(camera, xyz(45, 0, 0))).toBe(false);
    expect(aboveHorizon(camera, xyz(180, 0, 0))).toBe(false);
  });

  it('shows something high up beyond the horizon', () => {
    expect(aboveHorizon(camera, xyz(36, 0, 500_000))).toBe(true);
  });
});

describe('arrows on the screen', () => {
  // Looking straight down at 0, 0: north is up the screen, east is right.
  const view = {
    position: xyz(0, 0, 100_000),
    direction: { x: -1, y: 0, z: 0 },
    right: { x: 0, y: 1, z: 0 },
    up: { x: 0, y: 0, z: 1 },
  };
  const rotation = (heading: number) => {
    const v = { x: 0, y: 0, z: 0 };
    travelDirection(0, 0, heading, 0, v);
    return screenRotation(view, xyz(0, 0, 1000), v);
  };

  it('turn anticlockwise from up', () => {
    expect(rotation(0)).toBeCloseTo(0);
    expect(rotation(90)).toBeCloseTo(-Math.PI / 2);
    expect(rotation(270)).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(rotation(180)!)).toBeCloseTo(Math.PI);
    expect(rotation(45)).toBeCloseTo(-Math.PI / 4);
  });

  it('have no direction when flying along the line of sight', () => {
    const down = { x: -1, y: 0, z: 0 };
    expect(screenRotation(view, xyz(0, 0, 1000), down)).toBeNull();
    expect(screenRotation(view, xyz(0, 0, 200_000), { x: 0, y: 0, z: 1 })).toBeNull();
  });

  it('take heading and pitch from one place to another', () => {
    const from = { lon: 10, lat: 45, h: 0 };
    const east = headingPitchTo(from, { ...destination(from, 90, 10_000), h: 0 });
    expect(east.headingDeg).toBeCloseTo(90, 0);
    expect(east.pitchDeg).toBeCloseTo(0, 0);
    const up = headingPitchTo(from, { ...destination(from, 0, 10_000), h: 10_000 });
    expect(up.pitchDeg).toBeGreaterThan(40);
    expect(up.pitchDeg).toBeLessThan(50);
  });

  it('turn angles the short way round', () => {
    expect(approachAngle(350, 10, 0.5)).toBeCloseTo(360);
    expect(approachAngle(10, 350, 1)).toBeCloseTo(-10);
  });
});

describe('shapes', () => {
  it('draws a circle of the asked radius', () => {
    const center = { lon: 179.9, lat: 60 };
    for (const p of circlePoints(center, 50_000, 24)) expect(groundDistance(center, p)).toBeCloseTo(50_000, -1);
  });

  it('drops repeated points, including the closing one', () => {
    const a = { lon: 0, lat: 0 };
    const b = { lon: 0.1, lat: 0 };
    const c = { lon: 0.1, lat: 0.1 };
    expect(distinctPoints([a, a, b, b, c])).toEqual([a, b, c]);
    expect(distinctPoints([a, b, c, a], true)).toEqual([a, b, c]);
  });

  it('holds all the points in a circle, across the antimeridian too', () => {
    const points = [{ lon: 179, lat: 0 }, { lon: -179, lat: 0 }];
    const circle = enclosingCircle(points)!;
    expect(Math.abs(circle.center.lon)).toBeCloseTo(180, 3);
    for (const p of points) expect(groundDistance(circle.center, p)).toBeLessThanOrEqual(circle.radiusM + 1);
    expect(enclosingCircle([])).toBeNull();
  });

  it('backs the camera off further for a bigger or narrower view', () => {
    const range = fitRange(100_000, 1.2, 0.6, -Math.PI / 2);
    expect(fitRange(200_000, 1.2, 0.6, -Math.PI / 2)).toBeCloseTo(2 * range);
    expect(range).toBeGreaterThan(fitRange(100_000, 1.2, 1.2, -Math.PI / 2));
    expect(fitRange(0, 1.2, 0.6, -1)).toBeGreaterThan(1000);
  });
});

describe('labels', () => {
  it('keeps the more important of two that overlap', () => {
    const box = { width: 60, height: 14 };
    expect(
      declutter([
        { ...box, x: 100, y: 100, priority: 1 },
        { ...box, x: 130, y: 105, priority: 2 },
        { ...box, x: 300, y: 100, priority: 0 },
      ]),
    ).toEqual([false, true, true]);
  });
});
