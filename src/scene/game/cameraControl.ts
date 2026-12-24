/** The four camera modes, and the flights the store asks for. */
import {
  BoundingSphere,
  Cartesian3,
  HeadingPitchRange,
  Math as CesiumMath,
  Matrix4,
  PerspectiveFrustum,
  Transforms,
} from 'cesium';

import { destination, groundDistance } from '../../game';
import type { GeoPos, LonLat, ThreatKind } from '../../game';
import type { CameraCommand, CameraMode, Selection, Store } from '../../state/types';
import type { Tracked } from './flying';
import { approachAngle, enclosingCircle, fitRange, headingPitchTo } from './geometry';
import { toCartesian } from './kit';
import type { Kit } from './kit';

/** Starting distance behind what is followed, metres. */
const FOLLOW_RANGE_M: Readonly<Record<ThreatKind | 'interceptor', number>> = {
  ballistic: 40_000,
  cruise: 6000,
  drone: 2500,
  rocket: 5000,
  interceptor: 4000,
};
const FOLLOW_PITCH = CesiumMath.toRadians(-20);
/** Camera height above the ground in the unit view. */
const UNIT_EYE_M = 60;
const FLIGHT_S = 1.2;
/** While planning, the unit palette covers this much of the left side, CSS px. */
const PALETTE_PX = 240;

export class CameraControl {
  private mode: CameraMode = 'free';
  /** Which object the camera is behind, as type and number. */
  private followed: string | null = null;
  private unitId: string | null = null;
  private look = { heading: 0, pitch: 0 };
  private lookSet = false;
  private lastSeq = 0;
  private lastTime = 0;
  private restore: (() => void) | null = null;

  constructor(
    private readonly kit: Kit,
    private readonly store: Store,
    private readonly tracked: (selection: Selection) => Tracked | null,
  ) {}

  /** The unit the camera sits on in the unit view, so that its icon can be hidden. */
  get viewedUnit(): string | null {
    return this.mode === 'unitView' ? this.unitId : null;
  }

  update(now: number): void {
    const elapsed = Math.min(0.25, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;
    const command = this.store.cameraCommand.peek();
    if (command && command.seq !== this.lastSeq) {
      this.lastSeq = command.seq;
      this.obey(command);
    }
    const wanted = this.store.cameraMode.peek();
    if (wanted !== this.mode) this.enter(wanted);
    if (this.mode === 'follow') this.follow();
    else if (this.mode === 'unitView') this.unitView(elapsed);
  }

  destroy(): void {
    this.leave();
  }

  // ------------------------------------------------------------ modes

  private leave(): void {
    this.restore?.();
    this.restore = null;
    this.mode = 'free';
    this.followed = null;
    this.unitId = null;
  }

  private enter(mode: CameraMode): void {
    this.leave();
    const { camera, scene } = this.kit.viewer;
    const controller = scene.screenSpaceCameraController;
    camera.cancelFlight();
    this.mode = mode;
    if (mode === 'follow') {
      this.restore = () => camera.lookAtTransform(Matrix4.IDENTITY);
    } else if (mode === 'topDown') {
      const { enableTilt, enableLook } = controller;
      controller.enableTilt = false;
      controller.enableLook = false;
      this.restore = () => {
        controller.enableTilt = enableTilt;
        controller.enableLook = enableLook;
      };
      this.lookDown();
    } else if (mode === 'unitView') {
      const { enableInputs } = controller;
      controller.enableInputs = false;
      this.lookSet = false;
      this.restore = () => {
        controller.enableInputs = enableInputs;
      };
    }
  }

  private toFree(): void {
    this.leave();
    this.store.setCameraMode('free');
  }

  private follow(): void {
    const selection = this.store.selection.peek();
    const target = this.tracked(selection);
    if (!selection || !target) {
      this.toFree();
      return;
    }
    const { camera } = this.kit.viewer;
    const frame = Transforms.eastNorthUpToFixedFrame(target.position);
    const id = `${selection.type}${selection.id}`;
    if (id !== this.followed) {
      this.followed = id;
      camera.lookAtTransform(
        frame,
        new HeadingPitchRange(CesiumMath.toRadians(target.headingDeg), FOLLOW_PITCH, FOLLOW_RANGE_M[target.kind]),
      );
    } else {
      // In this frame the camera's position is its offset from the object, so keeping it keeps the player's orbit.
      camera.lookAtTransform(frame, Cartesian3.clone(camera.position));
    }
  }

  private unitView(elapsed: number): void {
    const scenario = this.store.scenario.peek();
    const selection = this.store.selection.peek();
    if (selection?.type === 'site' || selection?.type === 'defence') {
      if (selection.id !== this.unitId) this.lookSet = false;
      this.unitId = String(selection.id);
    }
    const unit = [...scenario.defences, ...scenario.sites].find((u) => u.id === this.unitId);
    if (!unit) {
      this.store.notify('Pick a Blue site or unit for the unit view');
      this.toFree();
      return;
    }
    const { pos } = unit;
    const eye = { ...pos, h: (this.kit.ground.height(pos.lon, pos.lat) ?? 0) + UNIT_EYE_M };
    const aim = this.aimFrom(eye);
    const share = this.lookSet ? 1 - Math.exp(-4 * elapsed) : 1;
    this.lookSet = true;
    this.look.heading = approachAngle(this.look.heading, aim.heading, share);
    this.look.pitch += (aim.pitch - this.look.pitch) * share;
    this.kit.viewer.camera.setView({
      destination: toCartesian(eye.lon, eye.lat, eye.h),
      orientation: {
        heading: CesiumMath.toRadians(this.look.heading),
        pitch: CesiumMath.toRadians(this.look.pitch),
        roll: 0,
      },
    });
  }

  /** Towards the selected threat or interceptor, else the nearest seen threat, else the nearest launcher. */
  private aimFrom(eye: GeoPos): { heading: number; pitch: number } {
    const run = this.store.sim.peek();
    const threats = run?.threats ?? [];
    const selection = this.store.selection.peek();
    const chosen = selection?.type === 'interceptor' ? run?.interceptors : selection?.type === 'threat' ? threats : [];
    let target: GeoPos | undefined = chosen?.find((t) => t.id === selection?.id)?.pos;
    if (!target) {
      let best = Infinity;
      for (const threat of threats) {
        const d = threat.seen ? groundDistance(eye, threat.pos) : Infinity;
        if (d < best) {
          best = d;
          target = threat.pos;
        }
      }
    }
    if (target) {
      const { headingDeg, pitchDeg } = headingPitchTo(eye, target);
      return { heading: headingDeg, pitch: CesiumMath.clamp(pitchDeg, -10, 75) };
    }
    const nearest = [...this.store.scenario.peek().launchers].sort(
      (a, b) => groundDistance(eye, a.pos) - groundDistance(eye, b.pos),
    )[0];
    const heading = nearest ? headingPitchTo(eye, { ...nearest.pos, h: eye.h }).headingDeg : this.look.heading;
    return { heading, pitch: 0 };
  }

  // ------------------------------------------------------------ flights

  private unitPositions(): LonLat[] {
    const { sites, defences, launchers } = this.store.scenario.peek();
    return [...sites, ...defences, ...launchers].map((u) => u.pos);
  }

  private fit(pitchDeg?: number, groundM?: number): boolean {
    const circle = enclosingCircle(this.unitPositions());
    if (!circle) return false;
    const { camera } = this.kit.viewer;
    const pitch = CesiumMath.toRadians(
      pitchDeg ?? (circle.radiusM < 200_000 ? -50 : circle.radiusM < 800_000 ? -65 : -90),
    );
    const frustum = camera.frustum;
    const aspect = frustum instanceof PerspectiveFrustum ? (frustum.aspectRatio ?? 2) : 2;
    const fov = frustum instanceof PerspectiveFrustum ? (frustum.fov ?? 1) : 1;
    const other = 2 * Math.atan(Math.tan(fov / 2) / Math.max(aspect, 1 / aspect));
    const [fovX, fovY] = aspect >= 1 ? [fov, other] : [other, fov];
    // Fit into what the palette leaves free, and aim to the left of the middle so that it ends up there.
    const width = this.kit.viewer.scene.canvas.clientWidth;
    const covered = this.store.phase.peek() === 'plan' ? Math.min(PALETTE_PX / width, 0.5) : 0;
    const freeFovX = 2 * Math.atan(Math.tan(fovX / 2) * (1 - covered));
    const range = fitRange(circle.radiusM, freeFovX, fovY, pitch);
    const aim = destination(circle.center, 270, covered * range * Math.tan(fovX / 2));
    const height = groundM ?? this.kit.ground.height(circle.center.lon, circle.center.lat) ?? 0;
    camera.flyToBoundingSphere(new BoundingSphere(toCartesian(aim.lon, aim.lat, height), 1), {
      offset: new HeadingPitchRange(0, pitch, range),
      duration: FLIGHT_S,
    });
    return true;
  }

  private lookDown(): void {
    if (this.fit(-90)) return;
    // Nothing placed: look straight down on where the camera already is.
    const { camera } = this.kit.viewer;
    const here = camera.positionCartographic;
    camera.flyTo({
      destination: Cartesian3.fromRadians(here.longitude, here.latitude, here.height),
      orientation: { heading: 0, pitch: -CesiumMath.PI_OVER_TWO, roll: 0 },
      duration: FLIGHT_S,
    });
  }

  private obey(command: NonNullable<CameraCommand>): void {
    if (command.type === 'fitScenario' && this.store.cameraMode.peek() === 'topDown') {
      if (this.mode !== 'topDown') this.enter('topDown');
      else this.fit(-90);
      return;
    }
    if (this.store.cameraMode.peek() !== 'free' || this.mode !== 'free') this.toFree();
    if (command.type === 'fitScenario') {
      this.fit(undefined, command.groundM);
      return;
    }
    const { camera } = this.kit.viewer;
    const pitch = CesiumMath.toRadians(-55);
    const height = Math.max(command.height, 500);
    camera.flyToBoundingSphere(new BoundingSphere(toCartesian(command.lon, command.lat, 0), 1), {
      offset: new HeadingPitchRange(0, pitch, height / Math.sin(-pitch)),
      duration: FLIGHT_S,
    });
  }
}
