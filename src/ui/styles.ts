// Shared Tailwind classes for the workbench layout and controls of both modes.
// The panes run to the window edges, so rows are separated by one line instead of being boxed.
export const modeLayout = "flex min-w-0 flex-1 flex-col min-[901px]:min-h-0";
export const resultLayout = "flex min-w-0 flex-col min-[901px]:min-h-0 min-[901px]:flex-1";

/** One row of controls across the window. */
export const toolRow = "flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card px-3 py-1";
/** One row with a half above each pane. The last track continues the change ruler. */
export const sidesRow =
  "grid min-w-0 shrink-0 grid-cols-1 divide-y divide-border border-b border-border min-[721px]:grid-cols-2 min-[721px]:divide-x min-[721px]:divide-y-0 min-[901px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_12px]";
export const statusBar =
  "z-30 flex min-w-0 shrink-0 flex-wrap items-stretch border-t border-border bg-surface-subtle text-xs max-[900px]:[@media(min-height:600px)]:sticky max-[900px]:[@media(min-height:600px)]:bottom-0";

export const intakeLayout = "mx-auto flex w-full max-w-5xl flex-1 flex-col gap-3 px-4 pt-5 pb-5 sm:gap-5 sm:px-8 sm:pt-[clamp(2.5rem,10vh,7rem)]";
export const introLayout = "flex flex-wrap items-center justify-between gap-x-6 gap-y-4";
export const introHeading = "text-2xl font-semibold tracking-tight text-balance sm:text-[28px]";
export const introDescription = "mt-1.5 text-sm text-pretty text-muted-foreground";
export const intakeSides = "grid min-w-0 shrink-0 grid-cols-1 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card min-[721px]:grid-cols-2 min-[721px]:divide-x min-[721px]:divide-y-0";
export const intakeHeader = "flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-4 text-sm font-semibold";

export const sideLabel = "shrink-0 text-[13px] leading-tight font-semibold text-foreground";

/** A document that is read instead of scrolled beside another one. */
export const page = "mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-4 px-4 py-6";

export const resultPlaceholder = "flex flex-col items-start gap-2 px-3 py-4 text-sm text-muted-foreground wrap-anywhere";

export const banner = "flex items-start gap-2 px-3 py-2 text-[13px] leading-relaxed wrap-anywhere";
export const errorBanner = banner + " bg-remove-tint text-remove";
export const warningBanner = banner + " bg-change-tint text-change";
export const infoBanner = banner + " bg-surface-subtle text-foreground";

export const spinner =
  "mr-1 inline-block size-3.5 shrink-0 align-[-2px] rounded-full border-[1.75px] border-border-strong border-t-foreground motion-safe:animate-spin";

export const kbdKey = "font-mono font-medium text-foreground";

export const paneLayout =
  "grid min-w-0 grid-cols-1 grid-rows-[repeat(2,clamp(10rem,50svh_-_10rem,24rem))] min-[901px]:min-h-65 min-[901px]:flex-1 min-[901px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_12px] min-[901px]:grid-rows-[minmax(0,1fr)] min-[901px]:overflow-hidden";

export const paneFrame = "flex min-h-0 min-w-0 flex-col overflow-hidden bg-card min-[901px]:border-r min-[901px]:border-border";

/** Names a pane when the panes are stacked. Side by side, the file row above them does. */
export const paneTitle =
  "flex min-h-8 shrink-0 items-center gap-2 border-y border-border bg-surface-subtle px-3 py-1.5 text-xs min-[901px]:hidden";

export const paneScroll = "workbench-scroll relative flex-1 overflow-auto [contain:strict] focus-visible:-outline-offset-2";

export const ghostPattern = "[background-image:var(--hatch)]";

export const gutterStatus =
  "group-data-[selected=true]:font-semibold group-data-[selected=true]:text-signal group-data-[status=added]:border-l-[3px] group-data-[status=added]:border-l-add group-data-[status=removed]:border-l-[3px] group-data-[status=removed]:border-l-remove group-data-[status=changed]:border-l-[3px] group-data-[status=changed]:border-l-change";

export const panel = "min-w-0 rounded-lg border border-border bg-card";
export const inputsLayout = "grid min-w-0 grid-cols-1 gap-3 min-[721px]:grid-cols-2";
export const intakeNote = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/80 pt-3.5 text-xs text-muted-foreground";
export const divider = "hidden h-3.5 w-px shrink-0 bg-border min-[721px]:block";
export const summaryFrame = panel + " flex flex-col";
export const summaryRow = "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2 text-xs";
