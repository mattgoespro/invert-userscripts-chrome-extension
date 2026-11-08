import type { LiveBuildOutput } from "@/shared/hooks/useLiveCompiledOutput";
import type { UserscriptCompileResult } from "@shared/model";

const UNKNOWN_BUILD_ERROR = "The build failed without an error message.";

function describeBuildError(error: unknown): string {
  const message =
    error && typeof error === "object" && "message" in error
      ? error.message
      : undefined;
  return typeof message === "string" && message ? message : UNKNOWN_BUILD_ERROR;
}

/** Tells a failed build apart from one that legitimately produced no output. */
export function readBuildOutput(
  result: UserscriptCompileResult
): LiveBuildOutput {
  return result.success
    ? { code: result.code ?? "", error: null }
    : { code: "", error: describeBuildError(result.error) };
}

export function readBuildRejection(error: unknown): LiveBuildOutput {
  return { code: "", error: describeBuildError(error) };
}
