import { type RefObject, useEffect } from "react";

/** Height covered by the on-screen keyboard, from the visual viewport (0 when it is not open). */
export function keyboardInset(layoutHeight: number, visual: { height: number; offsetTop: number }): number {
  const covered = layoutHeight - visual.height - visual.offsetTop;
  // Small gaps are browser chrome (URL bar), not a keyboard.
  return covered > 80 ? Math.round(covered) : 0;
}

/** Publishes `--kb-inset` so the phone layout can lift the composer above the keyboard. */
export function useKeyboardInset(target: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const visual = window.visualViewport;
    const element = target.current;
    if (!visual || !element) return;
    const update = () => element.style.setProperty("--kb-inset", `${keyboardInset(window.innerHeight, visual)}px`);
    update();
    visual.addEventListener("resize", update);
    visual.addEventListener("scroll", update);
    return () => {
      visual.removeEventListener("resize", update);
      visual.removeEventListener("scroll", update);
      element.style.removeProperty("--kb-inset");
    };
  }, [target]);
}
