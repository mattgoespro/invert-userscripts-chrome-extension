// @export-flags deepJS isoJS

import { isTopLevelFrame } from "./dom-frame-detection";
import { createLogger } from "./logger";
import {
  resolveAndObserveVideo,
  postVideoDetailsToParent,
  preparePage,
} from "./view-video-source-common";

const log = createLogger("Embedded | View Video Source");

/**
 * Embedded-frame entry: resolve the video here and forward details to the
 * top-frame main script. Never owns the banner UI.
 */
async function initViewVideoSourceEmbedded() {
  if (isTopLevelFrame()) {
    log.warn(
      "view-video-source-embedded is intended for embedded frames; aborting."
    );
    return;
  }

  log.info(`Running in embedded frame URL: `, location.origin);
  log.info("Starting video source resolver...");

  await resolveAndObserveVideo({
    onDetails: postVideoDetailsToParent,
    onNotFound: () => {
      log.warn("Unable to find video in embedded frame.");
    },
    onPlayerError: () => {
      log.warn("Video player failed to load in the embedded frame.");
    },
    foundMessage: "Found video in embedded frame. Starting quality observer...",
  });
}

async function loadViewVideoSourceEmbedded() {
  try {
    log.info(
      `Injected ujs-view-video-source-embedded script into document with url: ${window.location.href}`
    );

    preparePage();
    await initViewVideoSourceEmbedded();
  } catch (error) {
    console.error(
      "Script `Embedded | Open Video Source` threw an error.",
      error
    );
  }
}

loadViewVideoSourceEmbedded();
