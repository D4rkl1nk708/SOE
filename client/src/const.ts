export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

export const getLoginUrl = () => {
  return "/login";
};

import { Capacitor } from "@capacitor/core";

// Check if running in local mode (no OAuth configured, or app standalone no Android/iOS)
export const isLocalMode = () => {
  return true;
};
