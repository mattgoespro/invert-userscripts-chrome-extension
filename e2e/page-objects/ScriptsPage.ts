import { expect, type Page } from "@playwright/test";
import {
  readStoredUserscripts,
  waitForStoredTypescript,
} from "../helpers/chrome-sync";
import {
  editorNeedle,
  readTypescriptEditorText,
  replaceMonacoEditorContent,
  saveMonacoEditor,
  typescriptEditor,
  waitForTypescriptEditorText,
} from "../helpers/monaco";

/**
 * Page Object Model for the Scripts page (sidebar tab "Scripts" in Options).
 *
 * Assumes the page is already on options.html with the Scripts tab active.
 */
export class ScriptsPage {
  constructor(readonly page: Page) {}

  private scriptRow(name: string) {
    return this.explorer.locator(
      `[data-testid^='explorer-script-'][data-item-name="${name}"]`
    );
  }

  /** The Explorer tree inside the Scripts sidebar. */
  get explorer() {
    return this.page.getByTestId("explorer");
  }

  /** An Explorer row: a script, or a package with `kind: "package"`. */
  explorerRow(name: string, kind: "script" | "package" = "script") {
    return this.explorer.locator(
      `[data-testid^='explorer-${kind}-'][data-item-name="${name}"]`
    );
  }

  /** Expands or collapses an Explorer package row. */
  async setPackageExpanded(name: string, expanded: boolean) {
    const row = this.explorerRow(name, "package");
    if ((await row.getAttribute("aria-expanded")) !== String(expanded)) {
      await row.click();
    }
    await expect(row).toHaveAttribute("aria-expanded", String(expanded));
  }

  /** The script open in the editor, as an Explorer row. */
  private get activeRow() {
    return this.explorer
      .locator("[data-testid^='explorer-script-']")
      .filter({ has: this.page.locator(".border-l-accent") });
  }

  /** Opens an Explorer row's context menu and picks `item`. */
  async explorerMenu(row: ReturnType<Page["locator"]>, item: string) {
    await row.click({ button: "right" });
    await this.page
      .getByTestId("context-menu")
      .getByRole("menuitem", { name: item })
      .click();
  }

  /** Renames an Explorer row in place and waits for the new name. */
  async renameExplorerRow(
    row: ReturnType<Page["locator"]>,
    name: string,
    kind: "script" | "package" = "script"
  ) {
    await this.explorerMenu(row, "Rename");
    const input = this.explorer.getByTestId("explorer-rename-input");
    await input.fill(name);
    await input.press("Enter");
    await expect(this.explorerRow(name, kind)).toBeVisible({
      timeout: 15_000,
    });
  }

  // ─── Script List ──────────────────────────────────────────────────────────

  /** The sidebar panel containing the script list. */
  get scriptListPanel() {
    // react-resizable-panels v4 renders id and data-testid (not data-panel-id)
    return this.page.locator("[data-testid='scripts-sidebar']");
  }

  /** Create a new script and wait for it to appear in the list. */
  async createScript() {
    // Count current checkboxes before creating so each call reliably waits
    // for its own new script — .first() would immediately resolve for call 2+.
    const before = await this.scriptListPanel
      .locator("input[type='checkbox']")
      .count();
    await this.page.getByTitle("Create new script").click();
    await expect(
      this.scriptListPanel.locator("input[type='checkbox']")
    ).toHaveCount(before + 1, { timeout: 15_000 });
  }

  /**
   * Click a script in the list by name. Scoped to the sidebar panel to avoid
   * matching the script name appearing elsewhere on the page.
   * @param expectedEditorSnippet When provided, waits for the TypeScript editor
   *   to reflect the selected script before returning.
   */
  async selectScript(name: string, expectedEditorSnippet?: string) {
    await this.scriptRow(name).first().click();
    await expect(this.scriptTitle).toHaveAttribute("data-script-name", name, {
      timeout: 15_000,
    });
    await expect(
      this.scriptListPanel
        .locator(".border-l-accent")
        .getByText(name, { exact: true })
    ).toBeVisible({ timeout: 15_000 });
    await this.page.waitForSelector(
      "[data-testid='typescript-source'] .monaco-editor .view-lines",
      { timeout: 15_000 }
    );

    if (expectedEditorSnippet) {
      await waitForTypescriptEditorText(this.page, expectedEditorSnippet);
    }
  }

  /** Get all script names currently shown in the list. */
  async getScriptNames(): Promise<string[]> {
    return this.explorer
      .locator("[data-testid^='explorer-script-']")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-item-name") ?? "")
      );
  }

  /** Toggle the enabled/disabled switch for a script by name. */
  async toggleScript(name: string) {
    const item = this.scriptRow(name);
    const checkbox = item.locator("input[type='checkbox']");
    const slider = item.locator("label.switch--wrapper .switch--slider");
    const wasChecked = await checkbox.isChecked();
    const expectEnabled = !wasChecked;

    await slider.click({ force: true });

    // Wait for the toggleUserscript thunk to persist to chrome.storage.sync.
    // Sync omits `enabled` when false, so treat a missing flag as disabled.
    await expect
      .poll(
        async () => {
          const scripts = await readStoredUserscripts(this.page);
          return scripts.find((script) => script.name === name)?.enabled;
        },
        { timeout: 15_000 }
      )
      .toBe(expectEnabled);
  }

  /** Check whether the script's modified pulse indicator is visible. */
  async isScriptModified(name: string): Promise<boolean> {
    const item = this.scriptRow(name);
    return item.locator(".animate-pulse-indicator").isVisible();
  }

  /** Wait until the script's modified pulse indicator appears. */
  async waitForScriptModified(name: string) {
    const item = this.scriptRow(name);
    await expect(item.locator(".animate-pulse-indicator")).toBeVisible({
      timeout: 15_000,
    });
  }

  // ─── Script Metadata ──────────────────────────────────────────────────────

  /** The editor header showing the open script's package and name. */
  get scriptTitle() {
    return this.page.getByTestId("script-title");
  }

  /** Renames the open script in the Explorer and waits for the editor. */
  async setScriptName(name: string) {
    await this.renameExplorerRow(this.activeRow, name);
    await expect(this.scriptTitle).toHaveAttribute("data-script-name", name, {
      timeout: 15_000,
    });
  }

  /** Open Script details and return its "Where it runs" pattern list. */
  async urlPatternList() {
    await this.openOptionsPanel();
    return this.page.getByTestId("url-pattern-list");
  }

  /** Add a URL pattern from the Script details panel and wait for it to be saved. */
  async addUrlPattern(pattern: string) {
    const list = await this.urlPatternList();

    const input = this.page.getByRole("textbox", { name: "Add URL pattern" });
    await input.fill(pattern);
    await input.press("Enter");

    // Wait for the updateUserscript thunk to complete: the list only shows
    // the pattern after Redux accepts durable publication.
    await expect(list).toContainText(pattern, { timeout: 15_000 });
  }

  // ─── Options Panel ────────────────────────────────────────────────────────

  /** The editor header toggle for the Script details panel. */
  get scriptDetailsToggle() {
    return this.page.getByRole("button", {
      name: "Script details",
      exact: true,
    });
  }

  /** Open the Script details panel (no-op when it is already open). */
  async openOptionsPanel() {
    const drawer = this.page.getByRole("dialog", { name: "Script details" });
    if (!(await drawer.isVisible())) {
      await this.scriptDetailsToggle.click();
    }
    await expect(drawer).toBeVisible();
  }

  /** Expand a collapsible Script details section (no-op when already open). */
  async openDetailsSection(title: string) {
    await this.openOptionsPanel();
    const toggle = this.page
      .getByRole("dialog", { name: "Script details" })
      .getByRole("heading", { name: title })
      .getByRole("button");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }

  /** Close the Script details panel. */
  async closeOptionsPanel() {
    await this.page.getByTitle("Close details panel").click();
  }

  /** Delete the currently-selected script, confirming the in-app prompt. */
  async deleteCurrentScript() {
    await this.openOptionsPanel();
    await this.page.getByRole("button", { name: /Delete script/i }).click();
    await this.page
      .getByTestId("confirm-dialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
  }

  // ─── Code Editors ────────────────────────────────────────────────────────

  /** Type into the TypeScript editor and save with Ctrl+S. */
  async saveTypescriptCode(code: string) {
    const editor = typescriptEditor(this.page);
    await replaceMonacoEditorContent(editor, code);
    await saveMonacoEditor(this.page);

    const expected = code.replace(/\s+/g, " ").trim();
    await waitForStoredTypescript(this.page, { includes: expected });
    await waitForTypescriptEditorText(this.page, editorNeedle(code));
    // A successful storage write alone does not prove save completion: a
    // programmatic formatting update must not immediately dirty the model again.
    await expect(
      this.scriptListPanel.locator(".border-l-accent .animate-pulse-indicator")
    ).toBeHidden();
  }

  /** Replace TypeScript editor contents without saving. */
  async replaceTypescriptCode(code: string) {
    const editor = typescriptEditor(this.page);
    await replaceMonacoEditorContent(editor, code);
    const needle = editorNeedle(code);
    await waitForTypescriptEditorText(this.page, needle);
  }

  /** Read the TypeScript editor's visible source text. */
  async getTypescriptEditorText() {
    return readTypescriptEditorText(this.page);
  }

  // ─── Compiled Output Drawer ───────────────────────────────────────────────

  /** Click a drawer tab: "javascript", "css", or "errors". */
  async clickDrawerTab(tab: "javascript" | "css" | "errors") {
    await this.page
      .locator("[data-testid='output-drawer']")
      .getByText(tab, { exact: false })
      .first()
      .click();
  }

  /** Read the text content of the compiled output in the drawer. */
  async getCompiledOutput(): Promise<string> {
    const drawer = this.page.locator("[data-testid='output-drawer']");
    // Read visible Monaco editor lines
    const lines = drawer.locator(".view-line");
    return (await lines.allTextContents()).join("\n");
  }

  // ─── Import / Export ─────────────────────────────────────────────────────

  /** Open the Scripts actions menu (⋮). */
  async openActionsMenu() {
    await this.page.getByTitle("Script list options").click();
  }

  /** Trigger export and wait for the download event. */
  async exportScripts() {
    const [download] = await Promise.all([
      this.page.waitForEvent("download"),
      this._clickActionsMenuItem("Export"),
    ]);
    return download;
  }

  /** Trigger the import dialog. */
  async openImportDialog() {
    await this._clickActionsMenuItem("Import");
  }

  private async _clickActionsMenuItem(label: "Import" | "Export") {
    await this.page.getByTitle("Script list options").click();
    await this.page.getByRole("button", { name: label, exact: true }).click();
  }
}
