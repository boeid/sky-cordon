import { Cartesian3, Math as CesiumMath, type Camera } from 'cesium';

import type { CameraView } from '../app/params';

/** Moves the camera instantly to a pose given in degrees and metres. */
export function setCameraView(camera: Camera, view: Readonly<CameraView>): void {
  camera.setView({
    destination: Cartesian3.fromDegrees(view.lon, view.lat, view.height),
    orientation: {
      heading: CesiumMath.toRadians(view.heading),
      pitch: CesiumMath.toRadians(view.pitch),
      roll: CesiumMath.toRadians(view.roll),
    },
  });
}

/** Reads the current camera pose in degrees and metres. */
export function getCameraView(camera: Camera): CameraView {
  const position = camera.positionCartographic;
  return {
    lon: CesiumMath.toDegrees(position.longitude),
    lat: CesiumMath.toDegrees(position.latitude),
    height: position.height,
    heading: CesiumMath.toDegrees(camera.heading),
    pitch: CesiumMath.toDegrees(camera.pitch),
    roll: CesiumMath.toDegrees(camera.roll),
  };
}
