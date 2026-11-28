// @export-flags deepJS atStartJS isoJS

import { retry } from "./dom-utils";
import { createLogger } from "./logger";
import {
  VideoDetails,
  VideoQuality,
  QualityObserverUpdate,
  ResolveAndObserveVideoOptions,
  EmbeddedVideoDetailsMessage,
} from "./view-video-source-common.types";

const VIDEO_SELECTOR_RETRY_LIMIT = 500;
const VIDEO_SELECTOR_RETRY_INTERVAL = 2e3;
const VIDEO_QUALITY_CHECK_INTERVAL = 1e3;
const VIDEO_QUALITY_FULL_HD_CHECKS_LIMIT = 10;
const VIDEO_QUALITY_RESOLUTION_THRESHOLD = 360;
const EMBEDDED_FRAME_MESSAGE_SOURCE = "embeddedFrame";

const log = createLogger("View Video Source | Common");

export function getVideoSourceUrl(videoElement: HTMLVideoElement): string {
  return videoElement.currentSrc || videoElement.src;
}

export function hasVideoLoadFailed(videoElement: HTMLVideoElement): boolean {
  return videoElement.error != null;
}

export function videoDetailsFromElement(
  videoElement: HTMLVideoElement
): VideoDetails {
  return {
    src: getVideoSourceUrl(videoElement),
    dpi: videoElement.videoHeight,
  };
}

export function getQuality(dpi: number): VideoQuality {
  if (dpi > 0 && dpi < 720) return "standard";
  if (dpi >= 720 && dpi < 1080) return "hd";
  if (dpi >= 1080) return "full-hd";
  return "none";
}

export function findVideoElementInDocument() {
  return retry(
    () => {
      const videos = Array.from(document.querySelectorAll("video"));

      if (videos.length === 0) {
        log.warn("No video elements have been loaded in page yet...");
        return null;
      }

      const readyVideos = videos.filter(
        (el) => el.videoWidth >= VIDEO_QUALITY_RESOLUTION_THRESHOLD
      );

      if (readyVideos.length >= 1) {
        if (readyVideos.length > 1) {
          log.warn("Multiple videos found, returning the first result.");
        } else {
          log.info("Resolved video element.");
        }
        return readyVideos[0];
      }

      const failedVideos = videos.filter(hasVideoLoadFailed);

      if (failedVideos.length >= 1) {
        if (failedVideos.length > 1) {
          log.warn(
            "Multiple videos failed to load, returning the first result."
          );
        } else {
          log.warn("Resolved video element, but it failed to load.");
        }
        return failedVideos[0];
      }

      return null;
    },
    {
      waitTime: VIDEO_SELECTOR_RETRY_INTERVAL,
      retryLimit: VIDEO_SELECTOR_RETRY_LIMIT,
      retryMessage: "Querying video element...",
      timeoutMessage: "Couldn't resolve video element.",
      throwError: false,
    }
  );
}

export function observeVideoQuality(
  videoElement: HTMLVideoElement,
  onUpdate: (update: QualityObserverUpdate) => void
) {
  let checkCount = 0;

  const interval = setInterval(() => {
    checkCount++;
    const details = videoDetailsFromElement(videoElement);

    log.info(
      `Updated video details:
			URL: ${details.src}
			Quality: ${details.dpi === 0 ? "loading..." : `${details.dpi}p`}
		`
    );

    onUpdate({
      details,
      checkCount,
      stop: () => clearInterval(interval),
    });
  }, VIDEO_QUALITY_CHECK_INTERVAL);
}

export function handleQualityObserverUpdate(
  videoElement: HTMLVideoElement,
  { details, checkCount, stop }: QualityObserverUpdate,
  onDetails: (details: VideoDetails) => void,
  onPlayerError?: () => void
) {
  if (videoElement.error != null) {
    onPlayerError?.();
    stop();
    return;
  }

  if (checkCount === VIDEO_QUALITY_FULL_HD_CHECKS_LIMIT) {
    log.warn(
      `Video quality didn't changed to Full HD, quality checker completing with DPI '${details.dpi}p'.`
    );
    stop();
    onDetails(details);
    return;
  }

  log.info(
    `Quality checks made: ${checkCount}/${VIDEO_QUALITY_FULL_HD_CHECKS_LIMIT}`
  );

  onDetails(details);

  if (getQuality(details.dpi) === "full-hd") {
    stop();
    log.info(
      "Video quality changed to Full HD! The quality observer has ended."
    );
  }
}

export async function resolveAndObserveVideo(
  options: ResolveAndObserveVideoOptions
) {
  const {
    onDetails,
    onVideoResolved,
    onNotFound,
    onPlayerError,
    foundMessage = "Found video in page. Starting video quality observer...",
  } = options;

  const videoElement = await findVideoElementInDocument();
  onVideoResolved?.(videoElement);

  if (videoElement == null) {
    onNotFound?.();
    return;
  }

  if (videoElement.error) {
    const { code, message } = videoElement.error;
    const src = getVideoSourceUrl(videoElement);

    log.warn(
      `Video player encountered an error (MediaError ${code}): ${
        message || "no message"
      }`
    );

    if (src) {
      log.warn(`Failed video source URL: ${src}`);
    }

    onPlayerError?.(videoElement.error);
    return;
  }

  log.info(foundMessage);

  observeVideoQuality(videoElement, (update) =>
    handleQualityObserverUpdate(videoElement, update, onDetails, () =>
      onPlayerError?.(videoElement.error)
    )
  );
}

export function preparePage() {
  if (location.href.includes("camwhores.tv")) {
    document.querySelector("#camsoda-embed")?.remove();
  }
}

export function isEmbeddedVideoDetailsMessage(
  data: unknown
): data is EmbeddedVideoDetailsMessage {
  if (data == null || typeof data !== "object") {
    return false;
  }

  const message = data as Partial<EmbeddedVideoDetailsMessage>;
  return (
    message.source === EMBEDDED_FRAME_MESSAGE_SOURCE &&
    message.videoDetails != null
  );
}

export function postVideoDetailsToParent(details: VideoDetails) {
  log.info("Sending video details to parent frame...");
  window.parent.postMessage(
    {
      source: EMBEDDED_FRAME_MESSAGE_SOURCE,
      videoDetails: details,
    } satisfies EmbeddedVideoDetailsMessage,
    "*"
  );
  log.info(`${location.href}: sent video details to parent frame`);
}
