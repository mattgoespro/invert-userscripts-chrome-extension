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

/** One color per token role. */
interface EditorSyntax {
  /** Declarations: `const`, `class`, `enum`. */
  keyword: string;
  /** Control flow, imports and word operators. */
  control: string;
  operator: string;
  /** `&&`, `||`, `!`. */
  logical: string;
  func: string;
  param: string;
  property: string;
  type: string;
  primitive: string;
  /** `this` and `super`. */
  self: string;
  string: string;
  escape: string;
  regexp: string;
  number: string;
  /** `true`, `null`, `undefined`. */
  literal: string;
  enumMember: string;
  tag: string;
  attribute: string;
  pseudo: string;
  selectorId: string;
  unit: string;
  cssValue: string;
  punctuation: string;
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
  const rule = (
    token: string,
    foreground: string,
    fontStyle: SemanticTokenRule["fontStyle"] = ""
  ): SemanticTokenRule => ({ token, foreground, fontStyle });

  return [
    ...["class", "enum", "interface", "namespace", "typeParameter", "type"].map(
      (token) => rule(token, syntax.type)
    ),
    rule("parameter", syntax.param, "italic"),
    rule("enumMember", syntax.enumMember),
    rule("property", syntax.property),
    rule("function", syntax.func),
    rule("function.declaration", syntax.func, "bold"),
    rule("member", syntax.func),
    rule("member.declaration", syntax.func, "bold"),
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
      // overridden scope would paint the token with the wrong color.
      {
        scope: ["comment", "punctuation.definition.comment"],
        settings: { foreground: syntax.comment, fontStyle: "italic" },
      },
      {
        scope: [
          "storage.type.class.jsdoc",
          "punctuation.definition.block.tag.jsdoc",
        ],
        settings: { foreground: syntax.keyword, fontStyle: "" },
      },
      {
        scope: ["keyword", "storage", "storage.type", "storage.modifier"],
        settings: { foreground: syntax.keyword, fontStyle: "" },
      },
      {
        scope: [
          "keyword.control",
          "keyword.control.at-rule",
          "punctuation.definition.keyword",
          "keyword.other.important",
          "keyword.operator.new",
          "keyword.operator.expression",
        ],
        settings: { foreground: syntax.control, fontStyle: "" },
      },
      {
        scope: [
          "keyword.operator",
          "keyword.operator.type",
          "storage.type.function.arrow",
        ],
        settings: { foreground: syntax.operator, fontStyle: "" },
      },
      {
        scope: ["keyword.operator.logical"],
        settings: { foreground: syntax.logical, fontStyle: "" },
      },
      {
        scope: [
          "entity.name.function",
          "support.function",
          "variable.function",
          "meta.function-call entity.name.function",
        ],
        settings: { foreground: syntax.func, fontStyle: "" },
      },
      {
        scope: [
          "meta.definition.method entity.name.function",
          "meta.definition.function entity.name.function",
          "meta.definition.variable entity.name.function",
        ],
        settings: {
          foreground: syntax.func,
          fontStyle: "bold",
        },
      },
      {
        scope: [
          "entity.name.type",
          "entity.name.class",
          "entity.name.interface",
          "entity.other.inherited-class",
          "support.type",
          "support.class",
          "entity.other.attribute-name.class",
          "entity.other.attribute-name.placeholder",
        ],
        settings: { foreground: syntax.type, fontStyle: "" },
      },
      {
        scope: ["support.type.primitive", "support.type.builtin"],
        settings: { foreground: syntax.primitive, fontStyle: "" },
      },
      {
        scope: ["variable.parameter"],
        settings: {
          foreground: syntax.param,
          fontStyle: "italic",
        },
      },
      {
        scope: ["variable.scss", "variable.css"],
        settings: { foreground: syntax.param, fontStyle: "" },
      },
      {
        scope: [
          "variable.other.property",
          "variable.other.object.property",
          "variable.other.constant.property",
          "variable.object.property",
          "meta.object-literal.key",
          "support.type.property-name",
          "support.variable.property",
        ],
        settings: { foreground: syntax.property, fontStyle: "" },
      },
      {
        scope: [
          "variable",
          "variable.other.readwrite",
          "meta.definition.variable",
        ],
        settings: { foreground: palette.foreground, fontStyle: "" },
      },
      {
        scope: ["variable.language"],
        settings: { foreground: syntax.self, fontStyle: "" },
      },
      {
        scope: [
          "string",
          "string.template",
          "punctuation.definition.string",
          "string.unquoted",
        ],
        settings: { foreground: syntax.string, fontStyle: "" },
      },
      {
        scope: ["support.constant.property-value"],
        settings: { foreground: syntax.cssValue, fontStyle: "" },
      },
      {
        scope: [
          "constant.character.escape",
          "punctuation.definition.template-expression",
          "punctuation.section.embedded",
        ],
        settings: { foreground: syntax.escape, fontStyle: "" },
      },
      {
        scope: ["string.regexp"],
        settings: { foreground: syntax.regexp, fontStyle: "" },
      },
      {
        scope: ["constant.numeric", "constant.other.color", "support.constant"],
        settings: { foreground: syntax.number, fontStyle: "" },
      },
      {
        scope: ["keyword.other.unit"],
        settings: { foreground: syntax.unit, fontStyle: "" },
      },
      {
        scope: ["constant.language"],
        settings: { foreground: syntax.literal, fontStyle: "" },
      },
      {
        scope: ["variable.other.enummember"],
        settings: { foreground: syntax.enumMember, fontStyle: "" },
      },
      {
        scope: ["entity.name.tag"],
        settings: { foreground: syntax.tag, fontStyle: "" },
      },
      {
        scope: ["entity.other.attribute-name.attribute"],
        settings: { foreground: syntax.attribute, fontStyle: "" },
      },
      {
        scope: ["entity.other.attribute-name.id"],
        settings: { foreground: syntax.selectorId, fontStyle: "" },
      },
      {
        scope: [
          "entity.other.attribute-name.pseudo-class",
          "entity.other.attribute-name.pseudo-element",
        ],
        settings: { foreground: syntax.pseudo, fontStyle: "" },
      },
      {
        scope: [
          "punctuation",
          "meta.brace",
          "punctuation.separator",
          "punctuation.terminator",
          "punctuation.accessor",
        ],
        settings: { foreground: syntax.punctuation, fontStyle: "" },
      },
      {
        scope: ["punctuation.decorator", "meta.decorator entity.name.function"],
        settings: { foreground: syntax.func, fontStyle: "italic" },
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
      "editorBracketHighlight.foreground1": syntax.punctuation,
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
    operator: "#f5bc8d",
    logical: "#f5bc8d",
    func: "#d2ba02",
    param: "#0cc1fd",
    property: "#95d9fa",
    type: "#0becc5",
    primitive: "#00a88b",
    self: "#59c7bb",
    string: "#fd8c4b",
    escape: "#f2527d",
    regexp: "#0a96d9",
    number: "#96e465",
    literal: "#d064ae",
    enumMember: "#b9b6ff",
    tag: "#59c7bb",
    attribute: "#00a88b",
    pseudo: "#be6ef3",
    selectorId: "#d2ba02",
    unit: "#d064ae",
    cssValue: "#fd8c4b",
    punctuation: "#aaaaaa",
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
    operator: "#e49dbe",
    logical: "#e49dbe",
    func: "#e9b119",
    param: "#2abbff",
    property: "#84d2ff",
    type: "#65eab7",
    primitive: "#0bbc89",
    self: "#5fc132",
    string: "#b0cc32",
    escape: "#7786e7",
    regexp: "#c16bd8",
    number: "#ff8534",
    literal: "#ffae83",
    enumMember: "#b89942",
    tag: "#5fc132",
    attribute: "#0bbc89",
    pseudo: "#f263b0",
    selectorId: "#e9b119",
    unit: "#ffae83",
    cssValue: "#b0cc32",
    punctuation: "#aaaaaa",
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
    operator: "#feb2a2",
    logical: "#feb2a2",
    func: "#e2ac47",
    param: "#92a3ff",
    property: "#b5c2fe",
    type: "#1cdfce",
    primitive: "#10bdae",
    self: "#5eb7ea",
    string: "#3fc84f",
    escape: "#ff7952",
    regexp: "#e08800",
    number: "#fd8b9e",
    literal: "#91bc7a",
    enumMember: "#0e9beb",
    tag: "#5eb7ea",
    attribute: "#10bdae",
    pseudo: "#d97bd2",
    selectorId: "#e2ac47",
    unit: "#91bc7a",
    cssValue: "#3fc84f",
    punctuation: "#aaaaaa",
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
    operator: "#8be4b5",
    logical: "#8be4b5",
    func: "#fea260",
    param: "#2eb3ff",
    property: "#a2d8fe",
    type: "#0dc89d",
    primitive: "#15a986",
    self: "#17dbf3",
    string: "#9dc449",
    escape: "#73ab4c",
    regexp: "#3eb4c4",
    number: "#f0bb02",
    literal: "#cd7e3b",
    enumMember: "#ffa2a5",
    tag: "#17dbf3",
    attribute: "#15a986",
    pseudo: "#fe86c3",
    selectorId: "#fea260",
    unit: "#cd7e3b",
    cssValue: "#9dc449",
    punctuation: "#aaaaaa",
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
    operator: "#ffba8a",
    logical: "#ffba8a",
    func: "#ffc219",
    param: "#21c6ee",
    property: "#82dffb",
    type: "#31eb8d",
    primitive: "#0eaf65",
    self: "#15a1ae",
    string: "#90bc0c",
    escape: "#dc9903",
    regexp: "#aea6fd",
    number: "#fc8348",
    literal: "#5e98fd",
    enumMember: "#a8bb70",
    tag: "#15a1ae",
    attribute: "#0eaf65",
    pseudo: "#b26af7",
    selectorId: "#ffc219",
    unit: "#5e98fd",
    cssValue: "#90bc0c",
    punctuation: "#999999",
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
    operator: "#f1a3ba",
    logical: "#f1a3ba",
    func: "#bd8e01",
    param: "#02d2fd",
    property: "#4ab2d0",
    type: "#5ac083",
    primitive: "#029f5b",
    self: "#55a2fc",
    string: "#83a92e",
    escape: "#bbb3fe",
    regexp: "#d84867",
    number: "#ed7b44",
    literal: "#c47db1",
    enumMember: "#d3ac4c",
    tag: "#55a2fc",
    attribute: "#029f5b",
    pseudo: "#bd7dff",
    selectorId: "#bd8e01",
    unit: "#c47db1",
    cssValue: "#83a92e",
    punctuation: "#969696",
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
    operator: "#92bcf6",
    logical: "#92bcf6",
    func: "#fe933f",
    param: "#d0a60c",
    property: "#e5c25c",
    type: "#16c0a9",
    primitive: "#04e2c7",
    self: "#b368d0",
    string: "#9fcd2f",
    escape: "#55b363",
    regexp: "#19bdee",
    number: "#c5a6fe",
    literal: "#9f9242",
    enumMember: "#3d97e4",
    tag: "#b368d0",
    attribute: "#04e2c7",
    pseudo: "#f85a56",
    selectorId: "#fe933f",
    unit: "#9f9242",
    cssValue: "#9fcd2f",
    punctuation: "#999999",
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
    operator: "#e69aa5",
    logical: "#e69aa5",
    func: "#4cb9fd",
    param: "#12e9fb",
    property: "#48cbd8",
    type: "#00ebb9",
    primitive: "#00c096",
    self: "#c77891",
    string: "#7bd966",
    escape: "#ffa5ee",
    regexp: "#d9960e",
    number: "#f87f44",
    literal: "#d76747",
    enumMember: "#ae870a",
    tag: "#c77891",
    attribute: "#00c096",
    pseudo: "#948cfd",
    selectorId: "#4cb9fd",
    unit: "#d76747",
    cssValue: "#7bd966",
    punctuation: "#999999",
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
    operator: "#73dcff",
    logical: "#73dcff",
    func: "#5aa9ff",
    param: "#ffa552",
    property: "#b3c6ff",
    type: "#2fe0bd",
    primitive: "#4fc36a",
    self: "#ff6468",
    string: "#bfe66b",
    escape: "#f4a6ee",
    regexp: "#e08a3c",
    number: "#ffd84a",
    literal: "#ff9080",
    enumMember: "#d6c77a",
    tag: "#ff6468",
    attribute: "#4fc36a",
    pseudo: "#c78bff",
    selectorId: "#5aa9ff",
    unit: "#ff9080",
    cssValue: "#bfe66b",
    punctuation: "#a0a0a0",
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
    operator: "#f2b1f8",
    logical: "#f2b1f8",
    func: "#e6cd51",
    param: "#3fb7ff",
    property: "#a1d7fe",
    type: "#0eeec6",
    primitive: "#0db194",
    self: "#9d7acd",
    string: "#feac55",
    escape: "#b8850c",
    regexp: "#dd68c3",
    number: "#7ac16a",
    literal: "#06d6df",
    enumMember: "#17a8cd",
    tag: "#9d7acd",
    attribute: "#0db194",
    pseudo: "#bd94ff",
    selectorId: "#e6cd51",
    unit: "#06d6df",
    cssValue: "#feac55",
    punctuation: "#a3a3a3",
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
    operator: "#d2d17f",
    logical: "#d2d17f",
    func: "#22e4ff",
    param: "#70afff",
    property: "#9fc2f0",
    type: "#60e3a5",
    primitive: "#31a672",
    self: "#0997d2",
    string: "#f1b714",
    escape: "#3eb8b6",
    regexp: "#919240",
    number: "#fe93ad",
    literal: "#80ae1b",
    enumMember: "#c56c89",
    tag: "#0997d2",
    attribute: "#31a672",
    pseudo: "#9186fe",
    selectorId: "#22e4ff",
    unit: "#80ae1b",
    cssValue: "#f1b714",
    punctuation: "#9c9c9c",
    comment: "#7e7e7e",
  },
});
