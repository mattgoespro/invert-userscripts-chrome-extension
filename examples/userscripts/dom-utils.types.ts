export type RetryOptions = {
  waitTime?: number;
  retryLimit?: number;
  retryMessage?: string;
  timeoutMessage?: string;
  log?: boolean;
  throwError?: boolean;
};
