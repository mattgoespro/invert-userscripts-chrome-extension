// @export-flags isoJS
// @export-libraries webfontloader

import { getButtonMetadata, useButton } from "./button";
import { containsEmbeddedFrame, isTopLevelFrame } from "./dom-frame-detection";
import {
  makeResizable,
  makeDraggable,
  openUrl,
  createPageBanner,
  injectFonts,
} from "./dom-utils";
import { createLogger } from "./logger";
import { createIcon, linkMaterialIcons } from "./material-icons";
import { createToaster } from "./toasts";
import { Toaster } from "./toasts.types";
import {
  resolveAndObserveVideo,
  isEmbeddedVideoDetailsMessage,
  preparePage,
  getVideoSourceUrl,
} from "./view-video-source-common";
import { VideoDetails } from "./view-video-source-common.types";

const log = createLogger("Main | View Video Source");
let toaster: Toaster | null = null;

let isPreviewOpen = false;

const [viewSourceButton, updateViewSourceButton] = useButton("Open URL", {
  classes: ["ujs-view-src-btn"],
  disabled: true,
});

const [copySourceButton, updateCopySourceButton] = useButton("Copy URL", {
  classes: ["ujs-copy-src-btn"],
  disabled: true,
  onClickFn: () => () => {
    navigator.clipboard.writeText(
      getButtonMetadata(viewSourceButton).src as string
    );
    toaster?.showToast("info", "Copied video source URL to clipboard.");
  },
});

const [logVideoElementButton, updateLogVideoElementButton] = useButton(
  "Log Video Element",
  {
    classes: ["ujs-log-src-btn"],
    disabled: true,
  }
);

const [openPreviewBoxButton, updateOpenPreviewBoxButton] = useButton(
  "Open Preview",
  {
    classes: ["ujs-open-preview-box-btn"],
    disabled: true,
  }
);

function getUpdateButtonDpiText(button: HTMLButtonElement, dpi: number) {
  const { text } = getButtonMetadata(button);
  return `${text} (${dpi === 0 ? "loading..." : `${dpi}p`})`;
}

function applyVideoDetailsToBanner(
  details: VideoDetails,
  options: { dedup?: boolean; logParentUpdate?: boolean } = {}
) {
  const { dedup = false, logParentUpdate = false } = options;

  if (dedup) {
    const current = getButtonMetadata(viewSourceButton);

    if (current.src === details.src && current.dpi === details.dpi) {
      log.info("Button data src and dpi are equal, ignoring.");
      return;
    }
  }

  if (logParentUpdate) {
    log.info("Parent frame updating banner...");
  }

  const sharedData = { src: details.src, dpi: details.dpi };

  updateViewSourceButton({
    updateText: (button) => getUpdateButtonDpiText(button, details.dpi),
    onClickFn: onOpenVideoSourceClick(details.src),
    disabled: false,
    data: sharedData,
  });

  updateCopySourceButton({
    disabled: false,
    data: sharedData,
  });

  updateOpenPreviewBoxButton({
    disabled: isPreviewOpen,
    onClickFn: () => {
      document.body.appendChild(createVideoPreview(details.src));
      isPreviewOpen = true;
      updateOpenPreviewBoxButton({ disabled: true });
    },
  });
}

function dispatchVideoDetails(details: VideoDetails) {
  applyVideoDetailsToBanner(details, { dedup: true, logParentUpdate: true });
}

async function runLocalVideoResolver() {
  await resolveAndObserveVideo({
    onDetails: dispatchVideoDetails,
    onVideoResolved: (videoElement) => {
      if (videoElement == null) {
        return;
      }

      updateLogVideoElementButton({
        onClickFn: () => {
          console.dir(videoElement);
          const src = getVideoSourceUrl(videoElement);
          if (src) {
            console.log(src);
          }
        },
        disabled: false,
      });
    },
    onNotFound: () => {
      log.warn("Unable to find video in page.");
      toaster?.showToast("warn", "Unable to find video in page.");
    },
    onPlayerError: () => {
      toaster?.showToast("error", "Video player failed to load.");
    },
  });
}

function createVideoPreview(srcUrl: string) {
  const box = document.createElement("div");
  box.classList.add("ujs-video-preview-box");

  const header = document.createElement("div");
  header.classList.add("ujs-video-preview-box-header");
  header.appendChild(createIcon("open_with")); // 'move' icon
  box.appendChild(header);

  const previewVideoElement = document.createElement("video");
  previewVideoElement.classList.add("ujs-video-preview-player");
  previewVideoElement.src = srcUrl;
  previewVideoElement.muted = true;
  previewVideoElement.autoplay = true;
  previewVideoElement.loop = true;
  previewVideoElement.playsInline = true;
  previewVideoElement.controls = true;
  box.appendChild(previewVideoElement);

  const footer = document.createElement("div");
  footer.classList.add("ujs-video-preview-box-footer");
  box.appendChild(footer);

  makeResizable(box, footer);
  makeDraggable(box, header);

  return box;
}

function onOpenVideoSourceClick(srcUrl: string) {
  return () => {
    log.info("opening video source URL in new tab...");

    if (srcUrl.startsWith("blob:")) {
      alert(
        [
          "The resolved video has a blob file source URL.",
          "Search for the m3u8 stream file in the DevTools Network tab and download the video using the `lux` video downloader CLI.",
          "Example: `lux -m -O '<downloaded_file_name>' '<m3u8_url>'`",
        ].join("\n")
      );
      return;
    }

    openUrl(srcUrl);
  };
}

function createBanner() {
  const banner = createPageBanner(
    viewSourceButton,
    copySourceButton,
    openPreviewBoxButton,
    logVideoElementButton
  );
  document.body.appendChild(banner);
  log.info("Created page banner.");
  toaster = createToaster(banner);
}

/**
 * Only frames embedded in this page may update the banner, so other windows
 * can't swap in a URL that the "Open URL" button would then open.
 */
function isFromEmbeddedFrame(msgEvent: MessageEvent): boolean {
  return Array.from(document.querySelectorAll("iframe")).some(
    (iframe) => iframe.contentWindow === msgEvent.source
  );
}

function listenForEmbeddedVideoDetails() {
  window.addEventListener("message", (msgEvent) => {
    if (
      !isEmbeddedVideoDetailsMessage(msgEvent.data) ||
      !isFromEmbeddedFrame(msgEvent)
    ) {
      return;
    }

    log.info("Received video details from embedded frame.");
    applyVideoDetailsToBanner(msgEvent.data.videoDetails);
  });
}

/**
 * Top-frame entry: always own the banner, always listen for embedded updates,
 * and only resolve a local video when no fullscreen embed iframe is present yet.
 * An embed may appear later — message listening covers that case.
 */
async function initViewVideoSourceMain() {
  if (!isTopLevelFrame()) {
    log.warn("view-video-source-main is intended for the top frame; aborting.");
    return;
  }

  log.info(`${location.href} is the top frame.`);
  createBanner();
  listenForEmbeddedVideoDetails();

  if (containsEmbeddedFrame()) {
    log.info(`${location.href} contains an embedded frame.`);
    log.info(`${location.origin}: waiting for updates from embedded frame...`);
    return;
  }

  log.info("No embedded video frame found.");
  log.info("Starting local video source resolver...");
  await runLocalVideoResolver();
}

async function loadViewVideoSourceMain() {
  try {
    linkMaterialIcons();
    injectFonts("Open Sans");

    log.info(
      `Injected ujs-view-video-source-main script into document with url: ${window.location.href}`
    );

    preparePage();
    await initViewVideoSourceMain();
  } catch (error) {
    alert(
      [
        "Script `Main | Open Video Source` threw an error.",
        error instanceof Error ? error.stack : String(error),
      ].join("\n\n")
    );
    console.error(error);
  }
}

loadViewVideoSourceMain();
