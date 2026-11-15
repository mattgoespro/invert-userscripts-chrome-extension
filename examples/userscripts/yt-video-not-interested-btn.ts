/**
 * Inserts a "Not interested" button into a video's metadata row, which clicks that video's options button and then clicks the "Not
 * interested" menu option automatically.
 *
 * Buttons are automatically inserted as new videos are lazily loaded during scrolling.
 */
/**
 * Configuration for selectors provided in the prompt.
 */
const SELECTORS = {
  container:
    "yt-lockup-metadata-view-model > div.ytLockupMetadataViewModelTextContainer > div > yt-content-metadata-view-model > div",
  menuTrigger:
    "yt-lockup-metadata-view-model > div.ytLockupMetadataViewModelMenuButton > button-view-model > button",
  notInterestedOption:
    "yt-contextual-sheet-layout > div.ytContextualSheetLayoutContentContainer > yt-list-view-model > yt-list-item-view-model:nth-child(6) > div > div > button",
  processedFlag: "data-not-interested-injected",
};

/**
 * Executes the "Not interested" sequence for a specific video element.
 * @param container - The metadata container.
 */
async function handleNotInterested(container: HTMLElement) {
  try {
    const lockupRoot = container.closest("yt-lockup-metadata-view-model");
    const menuBtn: HTMLButtonElement = lockupRoot.querySelector(
      SELECTORS.menuTrigger
    );

    // Open the context menu
    menuBtn.click();

    // Wait briefly for the menu to be rendered in the DOM
    // YouTube's menus are often appended dynamically to the body or a global container
    await new Promise((resolve) => setTimeout(resolve, 50));

    const menuOption: HTMLButtonElement = document.querySelector(
      SELECTORS.notInterestedOption
    );
    menuOption.click();
  } catch (error) {
    console.error('Error triggered "Not interested" flow:', error);
  }
}

/**
 * Injects the buttons into the specified metadata row.
 */
function injectButtons() {
  const targets = document.querySelectorAll(
    `${SELECTORS.container}:not([${SELECTORS.processedFlag}])`
  );

  targets.forEach((container: HTMLElement) => {
    container.setAttribute(SELECTORS.processedFlag, "true");

    const btn = document.createElement("button");
    btn.innerText = "Not interested";
    btn.className = "not-interested-metadata-btn";

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleNotInterested(container);
    });

    container.appendChild(btn);
  });
}

// Initial run
injectButtons();

/**
 * Observe DOM changes to handle lazy-loaded videos coming into view.
 */
const observer = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    if (mutation.addedNodes.length) {
      injectButtons();
      break;
    }
  }
});

observer.observe(document.body, {
  childList: true,
  subtree: true,
});
