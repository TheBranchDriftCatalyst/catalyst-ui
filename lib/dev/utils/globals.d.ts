/**
 * Runtime configuration injected by the deployment as `window.ENV` (see the
 * generated config.js). It is absent during development and in tests, which
 * is why every read of it is optional-chained.
 */
export {};

declare global {
  interface Window {
    ENV?: {
      DEV_UTILS_ENABLED?: boolean;
      [key: string]: unknown;
    };
  }
}
