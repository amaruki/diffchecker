import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LockKeyholeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Changelog } from "./ui/Changelog";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { SpreadsheetMode } from "./SpreadsheetMode";
import { TextMode } from "./ui/text/TextMode";
import { ThemeSwitcher } from "./ui/ThemeSwitcher";

type Mode = "sheet" | "text";

const MODES: Array<{ id: Mode; label: string; hash: string }> = [
  { id: "sheet", label: "Spreadsheet", hash: "" },
  { id: "text", label: "Text & JSON", hash: "#text" },
];

const modeFromHash = (): Mode => (window.location.hash === "#text" ? "text" : "sheet");

/** Shell: mode switch, kept in the URL hash so a reload stays on the same mode. Both modes stay mounted. */
export function App() {
  const [mode, setMode] = useState<Mode>(modeFromHash);

  useEffect(() => {
    const onHash = () => setMode(modeFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Stop the browser from opening a file dropped outside the drop zones.
  useEffect(() => {
    const block = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  const select = (m: (typeof MODES)[number]) => {
    history.replaceState(null, "", m.hash || window.location.pathname + window.location.search);
    setMode(m.id);
  };

  return (
    <Tabs
      value={mode}
      onValueChange={(value) => {
        const next = MODES.find((entry) => entry.id === value);
        if (next) select(next);
      }}
      className="flex min-h-dvh flex-col min-[901px]:[@media(min-height:720px)]:h-dvh"
    >
      <header className="grid shrink-0 grid-cols-[auto_1fr] items-center gap-x-2 border-b border-border bg-card px-4 sm:px-6 min-[900px]:flex min-[900px]:gap-x-6">
        <span className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none">
            <rect width="24" height="24" rx="5" fill="#181a1f" />
            <rect x="4.5" y="5.5" width="6.5" height="13" rx="1" stroke="#e5e7eb" strokeWidth="1.6" />
            <rect x="13" y="5.5" width="6.5" height="13" rx="1" stroke="#60a5fa" strokeWidth="1.6" />
          </svg>
          Diffcheck
        </span>

        <TabsList className="max-[900px]:col-start-1 max-[900px]:col-end-3 max-[900px]:row-start-2 max-[900px]:justify-self-start" aria-label="Comparison type">
          {MODES.map((m) => (
            <TabsTrigger key={m.id} value={m.id}>
              {m.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <Changelog />
        <div className="ml-auto flex min-h-11 min-w-0 items-center gap-3 max-[900px]:col-start-2 max-[900px]:row-start-1 min-[900px]:ml-0">
          <p className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground" title="Files stay in your browser">
            <LockKeyholeIcon className="size-3.5 max-[359px]:hidden" aria-hidden />
            <span className="max-sm:hidden">Files stay in your browser</span>
            <span className="sm:hidden max-[359px]:sr-only">Local only</span>
          </p>
          <ThemeSwitcher />
        </div>
      </header>

      <main className="flex w-full min-w-0 flex-1 flex-col min-[901px]:min-h-0">
        <TabsContent value="sheet" keepMounted className="flex min-w-0 flex-1 flex-col min-[901px]:min-h-0">
          <ErrorBoundary scope="Spreadsheet mode">
            <SpreadsheetMode active={mode === "sheet"} />
          </ErrorBoundary>
        </TabsContent>
        <TabsContent value="text" keepMounted className="flex min-w-0 flex-1 flex-col min-[901px]:min-h-0">
          <ErrorBoundary scope="Text & JSON mode">
            <TextMode active={mode === "text"} />
          </ErrorBoundary>
        </TabsContent>
      </main>
    </Tabs>
  );
}
