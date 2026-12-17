import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

/** @type { (rootDir: string, files: string[]) => import("eslint").Linter.Config } */
function configureTsEslintConfig(rootDir, files) {
  return {
    files,
    ignores: ["**/node_modules/**", "**/dist/**"],
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: rootDir,
      },
    },
    rules: {
      "no-unused-vars": "off",
      "no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          varsIgnorePattern: "^_",
          argsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  };
}

const common = defineConfig(
  {
    ignores: ["**/node_modules/**", "**/dist/**"],
  },
  tseslint.configs.recommended
);

/** The IDE shows its own dialogs; browser alerts block the page and look foreign. */
const noBrowserDialogs = {
  files: ["packages/renderer/src/**/*.ts", "packages/renderer/src/**/*.tsx"],
  rules: {
    "no-restricted-globals": [
      "error",
      ...["alert", "confirm", "prompt"].map((name) => ({
        name,
        message: "Use the in-app dialogs (useConfirm, toasts) instead.",
      })),
    ],
    "no-restricted-properties": [
      "error",
      ...["alert", "confirm", "prompt"].map((property) => ({
        object: "window",
        property,
        message: "Use the in-app dialogs (useConfirm, toasts) instead.",
      })),
    ],
  },
};

const config = defineConfig(
  ...common,
  configureTsEslintConfig(import.meta.dirname, ["**/*.ts"]),
  noBrowserDialogs
);

export const base = {
  common,
  configureTsEslintConfig,
};

export default config;
