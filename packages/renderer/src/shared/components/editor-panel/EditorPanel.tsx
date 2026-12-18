import clsx from "clsx";

type EditorPanelProps = {
  children: React.ReactNode;
  className?: string;
};

export function EditorPanel({ children, className }: EditorPanelProps) {
  return (
    <div
      className={clsx(
        "h-full overflow-hidden rounded-default border border-border bg-surface-base shadow-[inset_0_1px_0_rgba(255,255,255,0.02)]",
        className
      )}
    >
      {children}
    </div>
  );
}
