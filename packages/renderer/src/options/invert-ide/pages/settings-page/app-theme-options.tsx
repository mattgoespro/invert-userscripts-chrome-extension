import type { SelectOption } from "@/shared/components/select/Select";
import { AppThemes } from "@shared/constants";

/** One select option per app theme, with its surfaces, selection and signal. */
export const APP_THEME_OPTIONS: SelectOption[] = AppThemes.map((theme) => ({
  value: theme.name,
  label: theme.displayName,
  adornment: (
    <span
      aria-hidden
      className="flex h-4 shrink-0 overflow-hidden rounded-[4px] border border-border"
    >
      {theme.swatches.map((color, index) => (
        <span key={index} className="w-5" style={{ background: color }} />
      ))}
    </span>
  ),
}));
