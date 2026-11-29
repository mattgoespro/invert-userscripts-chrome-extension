import { Typography } from "@/shared/components/typography/Typography";

type SettingsSectionProps = {
  title: string;
  /** Shown beside the title, such as an InfoTooltip. */
  titleAccessory?: React.ReactNode;
  description?: string;
  children: React.ReactNode;
};

export function SettingsSection({
  title,
  titleAccessory,
  description,
  children,
}: SettingsSectionProps) {
  return (
    <div className="border-b border-border-subtle py-(--section-padding)">
      {titleAccessory ? (
        <div className="flex items-center gap-1">
          <Typography variant="section-title">{title}</Typography>
          {titleAccessory}
        </div>
      ) : (
        <Typography variant="section-title">{title}</Typography>
      )}
      {description && (
        <Typography variant="body" className="mt-1 text-text-muted-strong">
          {description}
        </Typography>
      )}
      <div className="mt-md flex flex-col gap-(--field-gap)">{children}</div>
    </div>
  );
}
