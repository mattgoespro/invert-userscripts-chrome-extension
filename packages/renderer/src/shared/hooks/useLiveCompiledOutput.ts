import { useEffect, useRef, useState } from "react";

export interface LiveBuildOutput {
  code: string;
  /** Why the build failed, or null when `code` is its real output. */
  error: string | null;
}

/**
 * Each output lane owns seeding, debounce and acceptance of its latest build.
 * A failure belongs to the output it came with, so switching scripts or closing
 * the drawer, which reset the output to the saved code, also clear the failure.
 */
export function useLiveCompiledOutput(
  scriptId: string,
  savedCode: string,
  isOpen: boolean,
  build: () => Promise<LiveBuildOutput>
): LiveBuildOutput {
  const [output, setOutput] = useState<LiveBuildOutput>({
    code: savedCode,
    error: null,
  });
  const selectedId = useRef(scriptId);
  useEffect(() => {
    if (selectedId.current !== scriptId || !isOpen) {
      setOutput({ code: savedCode, error: null });
    }
    selectedId.current = scriptId;
  }, [scriptId, savedCode, isOpen]);

  useEffect(() => {
    if (!scriptId || !isOpen) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void build().then(
        (result) => {
          if (!cancelled) {
            setOutput(result);
          }
        },
        (error: unknown) => {
          if (!cancelled) {
            console.warn("Failed to build live output:", error);
            setOutput({ code: "", error: String(error) });
          }
        }
      );
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scriptId, isOpen, build]);
  return output;
}
