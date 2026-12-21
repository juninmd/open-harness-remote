import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

/** Minimal history-API router: the server serves the SPA shell for every known path. */
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

const snapshot = () => location.pathname + location.search;

export function navigate(to: string, options: { replace?: boolean } = {}) {
  const url = new URL(to, location.href);
  if (url.origin !== location.origin) {
    location.href = to;
    return;
  }
  const next = url.pathname + url.search + url.hash;
  if (next !== location.pathname + location.search + location.hash) {
    if (options.replace) history.replaceState(null, "", next);
    else history.pushState(null, "", next);
  }
  for (const listener of listeners) listener();
  if (url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView();
  else window.scrollTo(0, 0);
}

export function useLocation() {
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  const url = new URL(value, location.origin);
  return { pathname: url.pathname, search: url.search, params: url.searchParams };
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

export function Link({ href, onClick, target, ...rest }: LinkProps) {
  function handle(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (target && target !== "_self")) return;
    event.preventDefault();
    navigate(href);
  }
  return <a href={href} target={target} onClick={handle} {...rest} />;
}
