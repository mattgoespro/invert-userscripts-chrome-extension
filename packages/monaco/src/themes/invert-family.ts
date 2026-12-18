import { ThemeRegistration } from "@shikijs/core";
import type {
  SemanticTokenColors,
  SemanticTokenRule,
} from "../typescript/semantic-token-encoding";

/**
 * Colors for one editor theme in the Invert family. Each palette mirrors an app
 * theme's primitives (packages/renderer/src/assets/styles/base.css), so the code
 * editors read as part of the same surface instead of a separate dark panel.
 */
interface InvertEditorPalette {
  name: string;
  displayName: string;
  type: "dark";
  /** Editor surface; the app's `surface-base`. */
  background: string;
  /** Widgets, hovers and suggestions; the app's `surface-raised`. */
  raised: string;
  foreground: string;
  muted: string;
  faint: string;
  border: string;
  borderSubtle: string;
  /** The theme's signal color, used for the cursor and find matches. */
  accent: string;
  /** The theme's selection color. */
  selected: string;
  error: string;
  warning: string;
  info: string;
  syntax: EditorSyntax;
}

/**
 * One color per token role, grouped as VS Code's Dark Plus groups them: a role
 * says what a name is, not which grammar rule found it. Operators and
 * punctuation take the editor foreground.
 */
interface EditorSyntax {
  /** Declarations and language words: `const`, `class`, `new`, `this`, `true`, `null`, `${ }`. */
  keyword: string;
  /** Control flow and modules: `if`, `return`, `await`, `import`, `@use`. */
  control: string;
  /** Function and method names, declared or called. */
  func: string;
  /** Variables, parameters, properties, SCSS variables and CSS property names. */
  identifier: string;
  /** `const` bindings and enum members. */
  constant: string;
  /** Classes, interfaces, enums, type aliases and primitive types. */
  type: string;
  /** Strings and CSS values. */
  string: string;
  /** Escapes in strings, and CSS selectors. */
  escape: string;
  regexp: string;
  /** Numbers with their units. */
  number: string;
  comment: string;
}

/** Appends a two-digit hex alpha to a #rrggbb color. */
function alpha(hex: string, opacity: number): string {
  const channel = Math.round(opacity * 255)
    .toString(16)
    .padStart(2, "0");
  return `${hex.slice(0, 7)}${channel}`;
}

/** Semantic colors match the TextMate roles, so a name keeps its color at every use. */
function semanticTokenRules(syntax: EditorSyntax): SemanticTokenRule[] {
  const rule = (token: string, foreground: string): SemanticTokenRule => ({
    token,
    foreground,
    fontStyle: "",
  });

  return [
    ...["class", "enum", "interface", "namespace", "typeParameter", "type"].map(
      (token) => rule(token, syntax.type)
    ),
    rule("parameter", syntax.identifier),
    rule("property", syntax.identifier),
    rule("enumMember", syntax.constant),
    rule("function", syntax.func),
    rule("member", syntax.func),
  ];
}

function createInvertEditorTheme(
  palette: InvertEditorPalette
): ThemeRegistration & SemanticTokenColors {
  const { syntax } = palette;

  return {
    semanticTokenRules: semanticTokenRules(syntax),
    name: palette.name,
    displayName: palette.displayName,
    type: palette.type,
    fg: palette.foreground,
    bg: palette.background,
    settings: [
      {
        settings: {
          foreground: palette.foreground,
          background: palette.background,
        },
      },
      // Every rule sets fontStyle, and no scope repeats. shikiToMonaco maps each
      // token's color and style back to a scope, so an inherited style or an
      // overridden scope would paint the token with the wrong color. Punctuation
      // has no rule, so quotes and slashes keep their string's color.
      {
        scope: ["comment", "punctuation.definition.comment"],
        settings: { foreground: syntax.comment, fontStyle: "" },
      },
      {
        scope: [
          "keyword",
          "storage",
          "storage.type",
          "storage.modifier",
          "storage.type.class.jsdoc",
          "punctuation.definition.block.tag.jsdoc",
          "keyword.operator.new",
          "keyword.operator.expression",
          "keyword.other.important",
          "constant.language",
          "variable.language",
          "punctuation.definition.template-expression",
          "punctuation.section.embedded",
        ],
        settings: { foreground: syntax.keyword, fontStyle: "" },
      },
      {
        scope: [
          "keyword.control",
          "keyword.control.at-rule",
          "punctuation.definition.keyword",
        ],
        settings: { foreground: syntax.control, fontStyle: "" },
      },
      {
        scope: [
          "keyword.operator",
          "keyword.operator.type",
          "keyword.operator.logical",
        ],
        settings: { foreground: palette.foreground, fontStyle: "" },
      },
      {
        scope: [
          "entity.name.function",
          "support.function",
          "variable.function",
          "punctuation.decorator",
          "meta.decorator entity.name.function",
        ],
        settings: { foreground: syntax.func, fontStyle: "" },
      },
      {
        scope: [
          "entity.name.type",
          "entity.name.class",
          "entity.name.interface",
          "entity.name.namespace",
          "entity.other.inherited-class",
          "support.type",
          "support.class",
          "support.type.primitive",
          "support.type.builtin",
        ],
        settings: { foreground: syntax.type, fontStyle: "" },
      },
      {
        scope: [
          "variable",
          "variable.other.readwrite",
          "variable.parameter",
          "variable.other.property",
          "variable.other.object.property",
          "variable.object.property",
          "meta.object-literal.key",
          "meta.definition.variable.name",
          "support.variable",
          "support.variable.property",
          "support.type.property-name",
          "variable.scss",
          "variable.css",
          "entity.other.attribute-name",
          "entity.other.attribute-name.attribute",
        ],
        settings: { foreground: syntax.identifier, fontStyle: "" },
      },
      {
        scope: ["variable.other.constant", "variable.other.enummember"],
        settings: { foreground: syntax.constant, fontStyle: "" },
      },
      {
        scope: [
          "string",
          "string.template",
          "string.unquoted",
          "support.constant.property-value",
          "constant.other.color",
          "support.constant.color",
          "support.constant.font-name",
        ],
        settings: { foreground: syntax.string, fontStyle: "" },
      },
      {
        scope: [
          "constant.character.escape",
          "entity.name.tag",
          "entity.other.attribute-name.class",
          "entity.other.attribute-name.id",
          "entity.other.attribute-name.pseudo-class",
          "entity.other.attribute-name.pseudo-element",
          "entity.other.attribute-name.placeholder",
          "entity.other.attribute-name.parent-selector",
        ],
        settings: { foreground: syntax.escape, fontStyle: "" },
      },
      {
        scope: [
          "string.regexp",
          "keyword.control.anchor.regexp",
          "keyword.operator.quantifier.regexp",
          "keyword.operator.or.regexp",
          "keyword.operator.negation.regexp",
        ],
        settings: { foreground: syntax.regexp, fontStyle: "" },
      },
      {
        scope: ["constant.numeric", "keyword.other.unit"],
        settings: { foreground: syntax.number, fontStyle: "" },
      },
      {
        scope: ["invalid"],
        settings: { foreground: palette.error, fontStyle: "" },
      },
    ],
    colors: {
      "editor.background": palette.background,
      "editor.foreground": palette.foreground,
      "editorLineNumber.foreground": palette.faint,
      "editorLineNumber.activeForeground": palette.foreground,
      "editorCursor.foreground": palette.accent,
      "editor.lineHighlightBackground": alpha(palette.selected, 0.35),
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": alpha(palette.selected, 0.85),
      "editor.inactiveSelectionBackground": alpha(palette.selected, 0.45),
      "editor.selectionHighlightBackground": alpha(palette.selected, 0.5),
      "editor.wordHighlightBackground": alpha(palette.selected, 0.45),
      "editor.wordHighlightStrongBackground": alpha(palette.selected, 0.65),
      "editor.findMatchBackground": alpha(palette.accent, 0.45),
      "editor.findMatchHighlightBackground": alpha(palette.accent, 0.2),
      "editor.findMatchBorder": palette.accent,
      "editorIndentGuide.background1": palette.borderSubtle,
      "editorIndentGuide.activeBackground1": palette.border,
      "editorWhitespace.foreground": palette.borderSubtle,
      "editorBracketMatch.background": alpha(palette.selected, 0.6),
      "editorBracketMatch.border": alpha(palette.accent, 0.6),
      "editorBracketHighlight.foreground1": palette.foreground,
      "editorBracketHighlight.foreground2": syntax.keyword,
      "editorBracketHighlight.foreground3": syntax.func,
      "editorBracketHighlight.unexpectedBracket.foreground": palette.error,
      "editorGutter.background": palette.background,
      "editorError.foreground": palette.error,
      "editorWarning.foreground": palette.warning,
      "editorInfo.foreground": palette.info,
      "editorWidget.background": palette.raised,
      "editorWidget.foreground": palette.foreground,
      "editorWidget.border": palette.border,
      "editorHoverWidget.background": palette.raised,
      "editorHoverWidget.border": palette.border,
      "editorSuggestWidget.background": palette.raised,
      "editorSuggestWidget.border": palette.border,
      "editorSuggestWidget.foreground": palette.foreground,
      "editorSuggestWidget.highlightForeground": palette.accent,
      "editorSuggestWidget.selectedBackground": palette.selected,
      "editorSuggestWidget.selectedForeground": palette.foreground,
      "editorSuggestWidget.focusHighlightForeground": palette.accent,
      "list.hoverBackground": alpha(palette.selected, 0.5),
      "list.activeSelectionBackground": palette.selected,
      "list.activeSelectionForeground": palette.foreground,
      "list.highlightForeground": palette.accent,
      "quickInput.background": palette.raised,
      "input.background": palette.background,
      "input.border": palette.border,
      focusBorder: alpha(palette.accent, 0.6),
      "widget.shadow": "#00000080",
      "scrollbarSlider.background": alpha(palette.border, 0.6),
      "scrollbarSlider.hoverBackground": palette.border,
      "scrollbarSlider.activeBackground": palette.faint,
      "editorOverviewRuler.border": "#00000000",
      "editorCodeLens.foreground": palette.muted,
      "editorLink.activeForeground": palette.accent,
      "editorGhostText.foreground": palette.faint,
    },
  };
}

export const invertGraphite = createInvertEditorTheme({
  name: "invert-graphite",
  displayName: "Graphite",
  type: "dark",
  background: "#202020",
  raised: "#292929",
  foreground: "#e8e8e8",
  muted: "#b4b4b4",
  faint: "#868686",
  border: "#444444",
  borderSubtle: "#353535",
  accent: "#f4ee2a",
  selected: "#4d4d4d",
  error: "#ff7a7a",
  warning: "#ffa23a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#be6ef3",
    control: "#ff8ed0",
    func: "#d2ba02",
    identifier: "#95d9fa",
    constant: "#0cc1fd",
    type: "#0becc5",
    string: "#fd8c4b",
    escape: "#f2527d",
    regexp: "#0a96d9",
    number: "#96e465",
    comment: "#8b8b8b",
  },
});

export const invertGraphiteWarm = createInvertEditorTheme({
  name: "invert-graphite-warm",
  displayName: "Graphite Warm",
  type: "dark",
  background: "#202020",
  raised: "#292929",
  foreground: "#e8e8e8",
  muted: "#b4b4b4",
  faint: "#868686",
  border: "#444444",
  borderSubtle: "#353535",
  accent: "#e0ab3c",
  selected: "#4d4d4d",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#f263b0",
    control: "#ea605b",
    func: "#e9b119",
    identifier: "#84d2ff",
    constant: "#2abbff",
    type: "#65eab7",
    string: "#b0cc32",
    escape: "#7786e7",
    regexp: "#c16bd8",
    number: "#ff8534",
    comment: "#8b8b8b",
  },
});

export const invertGraphiteDusk = createInvertEditorTheme({
  name: "invert-graphite-dusk",
  displayName: "Graphite Dusk",
  type: "dark",
  background: "#202020",
  raised: "#292929",
  foreground: "#e8e8e8",
  muted: "#b4b4b4",
  faint: "#868686",
  border: "#444444",
  borderSubtle: "#353535",
  accent: "#b48cff",
  selected: "#4d4d4d",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#d97bd2",
    control: "#a772f4",
    func: "#e2ac47",
    identifier: "#b5c2fe",
    constant: "#92a3ff",
    type: "#1cdfce",
    string: "#3fc84f",
    escape: "#ff7952",
    regexp: "#e08800",
    number: "#fd8b9e",
    comment: "#8b8b8b",
  },
});

export const invertGraphiteEmber = createInvertEditorTheme({
  name: "invert-graphite-ember",
  displayName: "Graphite Ember",
  type: "dark",
  background: "#202020",
  raised: "#292929",
  foreground: "#e8e8e8",
  muted: "#b4b4b4",
  faint: "#868686",
  border: "#444444",
  borderSubtle: "#353535",
  accent: "#ff8c2e",
  selected: "#4d4d4d",
  error: "#ff8099",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#fe86c3",
    control: "#f27770",
    func: "#fea260",
    identifier: "#a2d8fe",
    constant: "#2eb3ff",
    type: "#0dc89d",
    string: "#9dc449",
    escape: "#73ab4c",
    regexp: "#3eb4c4",
    number: "#f0bb02",
    comment: "#8b8b8b",
  },
});

export const invertObsidian = createInvertEditorTheme({
  name: "invert-obsidian",
  displayName: "Obsidian",
  type: "dark",
  background: "#0a0a0a",
  raised: "#141414",
  foreground: "#e6e6e6",
  muted: "#a6a6a6",
  faint: "#727272",
  border: "#303030",
  borderSubtle: "#222222",
  accent: "#ffc400",
  selected: "#3a3a3a",
  error: "#ff7a7a",
  warning: "#ff9d3c",
  info: "#5aa9ff",
  syntax: {
    keyword: "#b26af7",
    control: "#ff87c3",
    func: "#ffc219",
    identifier: "#82dffb",
    constant: "#21c6ee",
    type: "#31eb8d",
    string: "#90bc0c",
    escape: "#dc9903",
    regexp: "#aea6fd",
    number: "#fc8348",
    comment: "#7a7a7a",
  },
});

export const invertObsidianDeep = createInvertEditorTheme({
  name: "invert-obsidian-deep",
  displayName: "Obsidian Deep",
  type: "dark",
  background: "#0a0a0a",
  raised: "#141414",
  foreground: "#c4c4c4",
  muted: "#9c9c9c",
  faint: "#6c6c6c",
  border: "#303030",
  borderSubtle: "#222222",
  accent: "#d99a1c",
  selected: "#3a3a3a",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#bd7dff",
    control: "#f66eb5",
    func: "#bd8e01",
    identifier: "#4ab2d0",
    constant: "#02d2fd",
    type: "#5ac083",
    string: "#83a92e",
    escape: "#bbb3fe",
    regexp: "#d84867",
    number: "#ed7b44",
    comment: "#7b7b7b",
  },
});

export const invertObsidianEmber = createInvertEditorTheme({
  name: "invert-obsidian-ember",
  displayName: "Obsidian Ember",
  type: "dark",
  background: "#0a0a0a",
  raised: "#141414",
  foreground: "#e6e6e6",
  muted: "#a6a6a6",
  faint: "#727272",
  border: "#303030",
  borderSubtle: "#222222",
  accent: "#ff5a2b",
  selected: "#3a3a3a",
  error: "#ff78a5",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#f85a56",
    control: "#ed78be",
    func: "#fe933f",
    identifier: "#e5c25c",
    constant: "#d0a60c",
    type: "#16c0a9",
    string: "#9fcd2f",
    escape: "#55b363",
    regexp: "#19bdee",
    number: "#c5a6fe",
    comment: "#7a7a7a",
  },
});

export const invertObsidianFrost = createInvertEditorTheme({
  name: "invert-obsidian-frost",
  displayName: "Obsidian Frost",
  type: "dark",
  background: "#0a0a0a",
  raised: "#141414",
  foreground: "#e6e6e6",
  muted: "#a6a6a6",
  faint: "#727272",
  border: "#303030",
  borderSubtle: "#222222",
  accent: "#62c4ff",
  selected: "#3a3a3a",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#2fd6bd",
  syntax: {
    keyword: "#948cfd",
    control: "#ca6dd0",
    func: "#4cb9fd",
    identifier: "#48cbd8",
    constant: "#12e9fb",
    type: "#00ebb9",
    string: "#7bd966",
    escape: "#ffa5ee",
    regexp: "#d9960e",
    number: "#f87f44",
    comment: "#7a7a7a",
  },
});

export const invertMatteGrey = createInvertEditorTheme({
  name: "invert-matte-grey",
  displayName: "Matte Grey",
  type: "dark",
  background: "#171717",
  raised: "#1f1f1f",
  foreground: "#ededed",
  muted: "#ababab",
  faint: "#7a7a7a",
  border: "#363636",
  borderSubtle: "#2a2a2a",
  accent: "#ffb000",
  selected: "#454545",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#c78bff",
    control: "#ff77b7",
    func: "#5aa9ff",
    identifier: "#b3c6ff",
    constant: "#ffa552",
    type: "#2fe0bd",
    string: "#bfe66b",
    escape: "#f4a6ee",
    regexp: "#e08a3c",
    number: "#ffd84a",
    comment: "#828282",
  },
});

export const invertBasalt = createInvertEditorTheme({
  name: "invert-basalt",
  displayName: "Basalt",
  type: "dark",
  background: "#1b1b1b",
  raised: "#242424",
  foreground: "#e0e0e0",
  muted: "#ababab",
  faint: "#7e7e7e",
  border: "#3c3c3c",
  borderSubtle: "#303030",
  accent: "#f9774e",
  selected: "#464646",
  error: "#ff7fa6",
  warning: "#e9ed5a",
  info: "#5aa9ff",
  syntax: {
    keyword: "#bd94ff",
    control: "#ff7461",
    func: "#e6cd51",
    identifier: "#a1d7fe",
    constant: "#3fb7ff",
    type: "#0eeec6",
    string: "#feac55",
    escape: "#b8850c",
    regexp: "#dd68c3",
    number: "#7ac16a",
    comment: "#858585",
  },
});

export const invertCarbon = createInvertEditorTheme({
  name: "invert-carbon",
  displayName: "Carbon",
  type: "dark",
  background: "#111111",
  raised: "#1a1a1a",
  foreground: "#f2f2f2",
  muted: "#ababab",
  faint: "#787878",
  border: "#343434",
  borderSubtle: "#282828",
  accent: "#00dcff",
  selected: "#404040",
  error: "#ff7a7a",
  warning: "#e9ed5a",
  info: "#6a97ff",
  syntax: {
    keyword: "#9186fe",
    control: "#f565dc",
    func: "#22e4ff",
    identifier: "#9fc2f0",
    constant: "#70afff",
    type: "#60e3a5",
    string: "#f1b714",
    escape: "#3eb8b6",
    regexp: "#919240",
    number: "#fe93ad",
    comment: "#7e7e7e",
  },
});
