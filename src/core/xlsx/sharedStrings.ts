import { MAX_WORKBOOK_CHARS, WorkbookParseError } from "./limits";
import type { XmlHandler } from "./xml";

/** Collects the plain text of each shared string. Rich text runs are joined; phonetic guides are dropped. */
export class SharedStringsHandler implements XmlHandler {
  readonly strings: string[] = [];
  private current = "";
  private chars = 0;
  private inText = false;
  private inPhonetic = false;

  open(name: string): void {
    if (name === "si") this.current = "";
    else if (name === "rPh") this.inPhonetic = true;
    else if (name === "t") this.inText = !this.inPhonetic;
  }

  close(name: string): void {
    if (name === "si") {
      this.chars += this.current.length;
      if (this.chars > MAX_WORKBOOK_CHARS) {
        throw new WorkbookParseError("This workbook contains more text than the browser can hold.");
      }
      this.strings.push(this.current);
    } else if (name === "rPh") this.inPhonetic = false;
    else if (name === "t") this.inText = false;
  }

  text(value: string): void {
    if (this.inText) this.current += value;
  }
}
