import { useEffect } from "react";
import { applyFaviconBadge, useUnseenBadgeCount } from "./browser-alerts";

/** Keeps the tab favicon in sync with sessions marked unseen on any page. */
export function AlertBadge() {
  const count = useUnseenBadgeCount();
  useEffect(() => { applyFaviconBadge(count); }, [count]);
  return null;
}
