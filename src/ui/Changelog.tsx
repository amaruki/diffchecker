import { ChevronRightIcon, HistoryIcon, XIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import changelog from "../../CHANGELOG.md?raw";

const version = import.meta.env.VITE_RELEASE_TAG || "Unreleased";

// ponytail: support only CHANGELOG.md headings, bullets, bold and code. Use a Markdown renderer if the format expands.
const releases = changelog.split(/^## /m).slice(1).flatMap((section) => {
  const [heading, ...groups] = section.split(/^### /m);
  const [, label, date] = heading?.trim().match(/^\[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?$/) ?? [];
  if (!label || !groups.length || (label === "Unreleased" && version !== label)) return [];
  return [{ name: label === "Unreleased" ? label : `v${label}`, date, groups }];
});

function format(text: string): ReactNode {
  return text.split(/(\*\*.+?\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**")) return <strong key={i} className="font-semibold text-foreground">{format(part.slice(2, -2))}</strong>;
    if (part.startsWith("`")) return <code key={i} className="text-[0.92em] text-foreground">{part.slice(1, -1)}</code>;
    return part;
  });
}

export function Changelog() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto text-muted-foreground max-[900px]:col-start-2 max-[900px]:row-start-2 max-[900px]:px-1"
        aria-label={`Changelog, ${version}`}
        aria-haspopup="dialog"
        aria-controls="changelog"
        title="View changelog"
        onClick={() => dialog.current?.showModal()}
      >
        <HistoryIcon aria-hidden className="max-[339px]:hidden" />
        <span className="max-[510px]:hidden">Changelog</span>
        <span className="max-w-24 truncate text-xs tabular-nums text-signal max-[360px]:max-w-20">{version}</span>
      </Button>
      <dialog
        ref={dialog}
        id="changelog"
        aria-labelledby="changelog-title"
        closedby="any"
        className="fixed inset-0 m-auto w-[min(40rem,calc(100%-1.5rem))] rounded-lg border border-border-strong bg-popover p-0 text-foreground shadow-lg backdrop:bg-black/45"
      >
        <div className="flex max-h-[85dvh] flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 sm:px-6">
            <h2 id="changelog-title" className="text-lg font-semibold">Changelog</h2>
            <Button variant="ghost" size="icon" className="ml-auto" aria-label="Close changelog" onClick={() => dialog.current?.close()}>
              <XIcon aria-hidden />
            </Button>
          </div>
          <div className="workbench-scroll divide-y divide-border overflow-y-auto overscroll-contain">
            {!releases.some((r) => r.name === version) && (
              <p className="px-4 py-4 text-muted-foreground sm:px-6">{version} · No notes for this build.</p>
            )}
            {releases.map(({ name, date, groups }) => (
              <details key={name} open={name === version} className="group">
                <summary className="flex min-h-12 list-none items-center gap-2 px-4 font-semibold hover:bg-muted focus-visible:-outline-offset-2 sm:px-6">
                  <ChevronRightIcon className="size-4 group-open:rotate-90" aria-hidden />
                  {name}
                  {name === version && <span className="text-xs font-medium text-signal">Current</span>}
                  {date && <time className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">{date}</time>}
                </summary>
                {groups.map((group) => {
                  const [title, ...items] = group.trim().split(/^- /m);
                  return (
                    <section key={title} className="px-4 pb-5 sm:px-6">
                      <h3 className="mb-2 font-semibold">{title?.trim()}</h3>
                      <ul className="list-disc space-y-2 pl-5 leading-relaxed text-muted-foreground marker:text-border-strong">
                        {items.map((item, i) => <li key={i} className="wrap-anywhere">{format(item.trim())}</li>)}
                      </ul>
                    </section>
                  );
                })}
              </details>
            ))}
          </div>
        </div>
      </dialog>
    </>
  );
}
