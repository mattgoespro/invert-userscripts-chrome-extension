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
    return this.scriptListPanel
      .locator("div.group")
      .filter({ has: this.page.getByText(name, { exact: true }) })
      .first();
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
    await this.scriptListPanel.getByText(name, { exact: true }).click();
    await expect(this.scriptNameInput).toHaveValue(name, { timeout: 15_000 });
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
    // Script name spans have overflow-hidden (unique to ScriptListItem name spans,
    // excludes the '//' decoration span in the header)
    const spans = this.scriptListPanel.locator(
      "span[class*='overflow-hidden']"
    );
    return spans.allTextContents();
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

  /** The name input in the editor toolbar. */
  get scriptNameInput() {
    return this.page.getByPlaceholder("Script name...");
  }

  /** Change the script name. Uses `fill` to replace the value entirely. */
  async setScriptName(name: string) {
    await this.scriptNameInput.fill(name);
    await this.scriptNameInput.press("Tab");
    // Wait for the updateUserscript thunk to complete: the sidebar reflects the new
    // name only after durable publication is accepted into Redux state.
    await expect(this.scriptListPanel).toContainText(name, { timeout: 15_000 });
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

  /** Set the module name for sharing (opens options panel, fills field, closes). */
  async setModuleName(moduleName: string) {
    await this.openDetailsSection("Share as a module");
    const input = this.page.getByPlaceholder("module-name");
    await input.fill(moduleName);
    await input.press("Tab");
  }

  /**
   * Delete the currently-selected script.
   * Accepts the confirm() dialog automatically.
   */
  async deleteCurrentScript() {
    this.page.on("dialog", (dialog) => dialog.accept());
    await this.openOptionsPanel();
    await this.page.getByRole("button", { name: /Delete script/i }).click();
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
