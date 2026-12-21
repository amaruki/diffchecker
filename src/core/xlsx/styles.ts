import { GENERAL_CODE, resolveFormat, type CellFormat } from "../format";
import { attribute, attributes, type XmlHandler, type XmlTag } from "./xml";

/** Collects the number format of every `cellXfs` entry, in order. */
export class StylesHandler implements XmlHandler {
  readonly formats: CellFormat[] = [];
  private readonly custom = new Map<number, string>();
  private inCellXfs = false;
  private inNumFmts = false;

  open(name: string, tag: XmlTag): void {
    if (name === "numFmts") this.inNumFmts = true;
    else if (name === "cellXfs") this.inCellXfs = true;
    else if (name === "numFmt" && this.inNumFmts) {
      const attrs = attributes(tag);
      this.custom.set(Number(attrs.get("numFmtId")), attrs.get("formatCode") ?? GENERAL_CODE);
    } else if (name === "xf" && this.inCellXfs) {
      this.formats.push(resolveFormat(Number(attribute(tag, "numFmtId") ?? 0), this.custom));
    }
  }

  close(name: string): void {
    if (name === "numFmts") this.inNumFmts = false;
    else if (name === "cellXfs") this.inCellXfs = false;
  }

  text(): void {}
}
