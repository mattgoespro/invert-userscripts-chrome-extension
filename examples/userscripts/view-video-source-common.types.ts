export type VideoDetails = {
  src: string;
  dpi: number;
};

export type QualityObserverUpdate = {
  details: VideoDetails;
  checkCount: number;
  stop: () => void;
};

export type VideoQuality = "standard" | "hd" | "full-hd" | "none";

export type EmbeddedVideoDetailsMessage = {
  source: "embeddedFrame";
  videoDetails: VideoDetails;
};

export type ResolveAndObserveVideoOptions = {
  onDetails: (details: VideoDetails) => void;
  onVideoResolved?: (videoElement: HTMLVideoElement | null) => void;
  onNotFound?: () => void;
  onPlayerError?: (error: MediaError | null) => void;
  foundMessage?: string;
};
