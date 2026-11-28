import { AppThemeName } from "./model";

export type AppThemeFamily =
  | "Matte Grey"
  | "Obsidian"
  | "Graphite"
  | "Basalt"
  | "Carbon";

export interface AppThemeDefinition {
  name: AppThemeName;
  displayName: string;
  description: string;
  family: AppThemeFamily;
  /** Representative colors for theme pickers: sunken, base and raised surfaces, accent. */
  swatches: [string, string, string, string];
}

export const DefaultAppTheme: AppThemeName = "matte-grey";

export const AppThemes: AppThemeDefinition[] = [
  {
    name: "matte-grey",
    displayName: "Matte Grey",
    description: "Neutral grey with an amber signal",
    family: "Matte Grey",
    swatches: ["#101010", "#171717", "#1f1f1f", "#ffb000"],
  },
  {
    name: "obsidian",
    displayName: "Obsidian",
    description: "Volcanic glass with a molten gold signal",
    family: "Obsidian",
    swatches: ["#040404", "#0a0a0a", "#141414", "#ffc400"],
  },
  {
    name: "obsidian-deep",
    displayName: "Obsidian Deep",
    description: "Volcanic glass, dimmed, with deep gold",
    family: "Obsidian",
    swatches: ["#040404", "#0a0a0a", "#141414", "#d99a1c"],
  },
  {
    name: "obsidian-ember",
    displayName: "Obsidian Ember",
    description: "Volcanic glass with a lava signal",
    family: "Obsidian",
    swatches: ["#040404", "#0a0a0a", "#141414", "#ff5a2b"],
  },
  {
    name: "obsidian-frost",
    displayName: "Obsidian Frost",
    description: "Volcanic glass with an ice signal",
    family: "Obsidian",
    swatches: ["#040404", "#0a0a0a", "#141414", "#62c4ff"],
  },
  {
    name: "graphite",
    displayName: "Graphite",
    description: "Pencil lead with a highlighter signal",
    family: "Graphite",
    swatches: ["#181818", "#202020", "#292929", "#f4ee2a"],
  },
  {
    name: "graphite-warm",
    displayName: "Graphite Warm",
    description: "Pencil lead with a brass signal",
    family: "Graphite",
    swatches: ["#181818", "#202020", "#292929", "#e0ab3c"],
  },
  {
    name: "graphite-dusk",
    displayName: "Graphite Dusk",
    description: "Pencil lead with a lilac signal",
    family: "Graphite",
    swatches: ["#181818", "#202020", "#292929", "#b48cff"],
  },
  {
    name: "graphite-ember",
    displayName: "Graphite Ember",
    description: "Pencil lead with an ember signal",
    family: "Graphite",
    swatches: ["#181818", "#202020", "#292929", "#ff8c2e"],
  },
  {
    name: "basalt",
    displayName: "Basalt",
    description: "Cooled lava stone with an ember signal",
    family: "Basalt",
    swatches: ["#141414", "#1b1b1b", "#242424", "#f9774e"],
  },
  {
    name: "carbon",
    displayName: "Carbon",
    description: "Woven fibre with an electric cyan signal",
    family: "Carbon",
    swatches: ["#0b0b0b", "#111111", "#1a1a1a", "#00dcff"],
  },
];

const AppThemeNames: ReadonlySet<string> = new Set(
  AppThemes.map((theme) => theme.name)
);

/** Resolves a stored app theme, falling back to the default for removed or unknown themes. */
export function resolveAppTheme(theme: string | undefined): AppThemeName {
  return theme && AppThemeNames.has(theme)
    ? (theme as AppThemeName)
    : DefaultAppTheme;
}

/** Options page query parameter: create a new script for this URL pattern. */
export const NEW_SCRIPT_PATTERN_PARAM = "new-script-pattern";
