import type { BlockContext, ParsedBlock, SheetBlock } from "../core/xlsx/sheetBlocks";

/** Parsing thread → block worker. "context" comes first and has no reply; each "block" has one. */
export type BlockRequest = { type: "context"; context: BlockContext } | { type: "block"; block: SheetBlock };
export type BlockReply = { type: "parsed"; block: ParsedBlock } | { type: "failed"; message: string };
