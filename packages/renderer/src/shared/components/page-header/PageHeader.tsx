import clsx from "clsx";
import { ReactNode } from "react";
import { Typography } from "../typography/Typography";

type PageHeaderProps = {
  title: string;
  description?: ReactNode;
  /** Controls beside the title, such as buttons. */
  actions?: ReactNode;
  className?: string;
};

/**
 * The title block at the top of each IDE page. The title row has a fixed height,
 * so the title sits at the same height on every page whatever its actions are.
 * Pages place it at the same inset: `px-md` and `pt-(--page-padding)`.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: PageHeaderProps) {
  return (
    <header className={clsx("flex shrink-0 flex-col gap-1", className)}>
      <div className="flex h-(--button-height) items-center justify-between gap-md">
        <Typography variant="subtitle" className="min-w-0 truncate">
          {title}
        </Typography>
        {actions}
      </div>
      {description && <Typography variant="body">{description}</Typography>}
    </header>
  );
}
