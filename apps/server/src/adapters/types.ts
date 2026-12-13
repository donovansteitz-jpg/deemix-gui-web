export interface DownloadRequest {
  /** Deezer URL to download. */
  url: string;
  /** Requested audio bitrate, or "flac". */
  bitrate: string;
}

export interface DownloadHandlers {
  onProgress(percent: number, message: string): void;
}

export interface DownloadResult {
  ok: boolean;
  message: string;
  /** Absolute paths of the saved files, when deemix wrote any. */
  files?: string[];
}

export interface CliAdapter {
  /** True when the configured CLI can be executed. */
  isAvailable(): Promise<boolean>;
  /** Run one download. Resolve (never reject) with the outcome. */
  download(
    request: DownloadRequest,
    handlers: DownloadHandlers,
    signal: AbortSignal,
  ): Promise<DownloadResult>;
}
