import { ROW_STATUS } from "../core/pack";

const SAME = ROW_STATUS.indexOf("same");

/** Status per visible entry, for the overview of changes. A collapsed gap counts as unchanged. */
export function visibleStatus(visible: Int32Array, status: Uint8Array): Uint8Array {
  const out = new Uint8Array(visible.length);
  for (let v = 0; v < out.length; v++) out[v] = visible[v]! >= 0 ? status[visible[v]!]! : SAME;
  return out;
}
