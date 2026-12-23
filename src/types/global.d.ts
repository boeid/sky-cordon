import type { SkyTestHook } from '../app/testHook';

declare global {
  interface Window {
    /** Where CesiumJS loads its Workers, Assets, ThirdParty and Widgets from. Set in src/app/cesiumBase.ts. */
    CESIUM_BASE_URL?: string;
    /** Test hook, see src/app/testHook.ts. */
    __sky?: SkyTestHook;
  }
}

export {};
