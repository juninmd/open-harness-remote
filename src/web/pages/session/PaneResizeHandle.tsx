import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  DEFAULT_SIDE_PANE_WIDTH,
  clampPaneWidth,
  paneWidthBounds,
  readStoredPaneWidth,
  resolvePaneResizeKey,
  writeStoredPaneWidth,
  type PaneWidthBounds,
} from "../../app/pane-resize";

function initialBounds(): PaneWidthBounds {
  return paneWidthBounds(typeof window === "undefined" ? 1024 : window.innerWidth);
}

/** Width, bounds and persistence for the desktop side pane; clamped whenever the viewport changes. */
export function usePaneResize(panesRef: RefObject<HTMLElement | null>, active: boolean) {
  const [width, setWidthState] = useState(() => clampPaneWidth(readStoredPaneWidth() ?? DEFAULT_SIDE_PANE_WIDTH, initialBounds()));
  const [bounds, setBounds] = useState<PaneWidthBounds>(initialBounds);
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(width);

  const currentBounds = useCallback(() => {
    const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
    return paneWidthBounds(viewportWidth, panesRef.current?.clientWidth);
  }, [panesRef]);

  const apply = useCallback((next: number, persist: boolean) => {
    const nextBounds = currentBounds();
    const clamped = clampPaneWidth(next, nextBounds);
    widthRef.current = clamped;
    setBounds(previous => previous.min === nextBounds.min && previous.max === nextBounds.max ? previous : nextBounds);
    setWidthState(current => current === clamped ? current : clamped);
    if (persist) writeStoredPaneWidth(clamped);
    return clamped;
  }, [currentBounds]);

  useEffect(() => {
    if (!active) {
      setResizing(false);
      return;
    }
    const sync = () => { apply(widthRef.current, false); };
    sync();
    window.addEventListener("resize", sync);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    if (panesRef.current) observer?.observe(panesRef.current);
    return () => {
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [active, apply, panesRef]);

  return { width, bounds, resizing, setResizing, resize: apply };
}

type PaneResizeHandleProps = {
  value: number;
  bounds: PaneWidthBounds;
  dragging: boolean;
  onResize: (next: number, persist: boolean) => void;
  onDraggingChange: (dragging: boolean) => void;
};

type DragState = { pointerId: number; startX: number; startWidth: number; latest: number };

export function PaneResizeHandle({ value, bounds, dragging, onResize, onDraggingChange }: PaneResizeHandleProps) {
  const drag = useRef<DragState | null>(null);
  const control = useRef<HTMLDivElement>(null);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: value, latest: value };
    event.currentTarget.setPointerCapture(event.pointerId);
    control.current?.focus({ preventScroll: true });
    onDraggingChange(true);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    event.preventDefault();
    const next = state.startWidth + (state.startX - event.clientX);
    state.latest = next;
    onResize(next, false);
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    onDraggingChange(false);
    onResize(state.latest, true);
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    onDraggingChange(false);
    onResize(state.startWidth, false);
  }

  function restoreDefault() {
    onResize(DEFAULT_SIDE_PANE_WIDTH, true);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next = resolvePaneResizeKey(event.key, value, { shiftKey: event.shiftKey, bounds });
    if (next === null) return;
    event.preventDefault();
    onResize(next, true);
  }

  return (
    <div
      ref={control}
      className="pane-resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Redimensionar painel lateral"
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      data-dragging={dragging ? "true" : undefined}
      title="Arraste para redimensionar · duplo clique restaura"
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onDoubleClick={event => { event.preventDefault(); restoreDefault(); }}
      onKeyDown={keyDown}
    />
  );
}
