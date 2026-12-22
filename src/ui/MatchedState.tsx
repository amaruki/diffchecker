import { infoBanner, page } from "./styles";
import type { WorkbookReportSummary } from "../core/workbookReport";
import { plural } from "./summary";

export function MatchedState({ summary, showVerdict = true }: { summary: WorkbookReportSummary; showVerdict?: boolean }) {
  const { options } = summary;
  const relaxed = [
    options.ignoreCase && "case ignored",
    options.trimWhitespace && "whitespace trimmed",
    options.ignoreEmpty && "empty cells ignored",
    options.compareMode === "formulas" && "formulas compared",
  ].filter(Boolean) as string[];

  return (
    <section className={`${showVerdict ? page : "flex min-w-0 flex-col gap-4"} wrap-anywhere`} aria-live="polite">
      {showVerdict && (
        <div className="min-w-0">
          <h2 className="text-xl font-semibold text-add">No differences found</h2>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            <span className="text-foreground">{summary.originalName}</span> and <span className="text-foreground">{summary.modifiedName}</span> have
            matching sheets and cell contents{relaxed.length > 0 && ` (${relaxed.join(", ")})`}.
          </p>
        </div>
      )}
      {summary.sheetOrderChanged && <p className={infoBanner}>The sheets appear in a different order. Their contents match.</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-border-strong">
            <tr className="[&_th]:py-2 [&_th]:pr-6 [&_th]:font-medium [&_th]:text-balance [&_th]:text-muted-foreground">
              <th>Sheet</th>
              <th>Dimensions</th>
              <th>Rows compared</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/80">
            {summary.sheets.map((s) => {
              const [rows, columns] = s.originalSize ?? [0, 0];
              return (
                <tr key={s.modifiedName} className="hover:bg-surface-subtle/40 [&_td]:py-2 [&_td]:pr-6">
                  <td className="font-medium text-foreground">{s.modifiedName}</td>
                  <td className="text-muted-foreground tabular-nums">
                    {plural(rows, "row")} × {plural(Math.max(columns, s.modifiedSize?.[1] ?? 0), "col")}
                  </td>
                  <td className="text-muted-foreground tabular-nums">
                    {s.comparedRows.toLocaleString()} / {s.comparedRows.toLocaleString()}
                  </td>
                  <td className="font-medium text-add">Identical</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
