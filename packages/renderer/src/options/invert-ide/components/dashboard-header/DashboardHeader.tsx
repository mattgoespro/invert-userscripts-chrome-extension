import { CodeLine } from "@/shared/components/code-line/CodeLine";

export function DashboardHeader() {
  return (
    <header className="relative border-b border-border bg-surface-raised p-0">
      <div className="relative flex items-center justify-start px-lg py-md">
        <CodeLine code="export function InvertUserscripts (doc: Document): void {" />
      </div>
    </header>
  );
}
