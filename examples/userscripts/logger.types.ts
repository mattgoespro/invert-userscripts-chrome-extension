import { PrettyStringifyOptions } from "./pretty-stringify.types";

export type LogMessage = unknown;

export type CreateLogMessageOptions = {
  level: LogLevel;
  addPrefix: boolean | LogPrefixFn;
};

export type CreateLogMessageFn = (
  message: LogMessage,
  options?: CreateLogMessageOptions
) => string;

export type Logger = {
  name: string;
  options: LoggerOptions;
  info: (...messageArgs: LogMessage[]) => void;
  next: Logger["info"];
  verbose: (...messageArgs: LogMessage[]) => void;
  warn: (...messageArgs: LogMessage[]) => void;
  error: (...messageArgs: LogMessage[]) => void;
  debug: (...messageArgs: LogMessage[]) => void;
  errorStack: (error: Error) => void;
  createLogMessage: CreateLogMessageFn;
};

export type LevelsPriority = {
  debug: number;
  verbose: number;
  info: number;
  warn: number;
  error: number;
};

export type LogLevel = keyof LevelsPriority;

/**
 * A user-provided function option to format the logger prefix and level.
 *
 * @param name the logger name
 * @param level the log level
 * @returns the formatted prefix string
 */
export type LogPrefixFn = (loggerName: string, level: LogLevel) => string;

export type LogColors = {
  message: (text: string) => string;
  prefix: (text: string) => string;
  levelInfo: (text: string) => string;
  levelWarn: (text: string) => string;
  levelError: (text: string) => string;
};

export type LoggerOptions = PrettyStringifyOptions & {
  level?: LogLevel;
  prefix?: boolean | LogPrefixFn;
  colors?: Partial<LogColors>;
};
