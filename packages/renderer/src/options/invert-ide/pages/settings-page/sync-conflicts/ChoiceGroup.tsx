import clsx from "clsx";

interface ChoiceGroupProps {
  label: string;
  options: Array<{ key: string; label: string }>;
  value?: string;
  disabled?: boolean;
  onChange: (key: string) => void;
}

/** A compact single-choice control for one conflict. */
export function ChoiceGroup({
  label,
  options,
  value,
  disabled,
  onChange,
}: ChoiceGroupProps) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex shrink-0 flex-wrap rounded-default bg-surface-input p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          role="radio"
          aria-checked={value === option.key}
          disabled={disabled}
          onClick={() => onChange(option.key)}
          className={clsx(
            "h-7 cursor-pointer rounded-[calc(var(--geometry-border-radius)-2px)] px-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed",
            value === option.key
              ? "bg-selected text-foreground"
              : "text-text-muted hover:text-foreground"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
