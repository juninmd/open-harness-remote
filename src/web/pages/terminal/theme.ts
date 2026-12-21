import type { ITheme } from "@xterm/xterm";

// The terminal keeps a fixed dark palette in every appearance: it is a code
// surface, and a light app theme must never turn the TUI unreadable.
export const terminalTheme: ITheme = {
  background: "#050608",
  foreground: "#e6e9ef",
  cursor: "#8b97ff",
  cursorAccent: "#050608",
  selectionBackground: "#26324a",
  black: "#15171c",
  red: "#ff8585",
  green: "#41d99a",
  yellow: "#f2b95d",
  blue: "#8b97ff",
  magenta: "#c39bff",
  cyan: "#6fd7e8",
  white: "#eef0f4",
  brightBlack: "#6e7684",
};
