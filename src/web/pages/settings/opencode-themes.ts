import type { ChoiceGroup } from "../../app/choices";

/** Built-in OpenCode themes (opencode.ai/docs/themes); a custom theme file name is still accepted through the select's free-text option. */
const NAMES = [
  "aura", "ayu", "carbonfox", "catppuccin", "catppuccin-frappe", "catppuccin-macchiato", "cobalt2", "cursor", "dracula", "everforest",
  "flexoki", "github", "gruvbox", "kanagawa", "lucent-orng", "material", "matrix", "mercury", "monokai", "nightowl", "nord", "one-dark",
  "opencode", "opencode-classic", "orng", "osaka-jade", "palenight", "rosepine", "solarized", "synthwave84", "tokyonight", "vercel",
  "vesper", "zenburn",
];

export const OPENCODE_THEMES: ChoiceGroup[] = [
  { choices: [{ value: "system", label: "Seguir o terminal (system)" }] },
  { label: "Temas do OpenCode", quiet: true, choices: NAMES.map(value => ({ value })) },
];
