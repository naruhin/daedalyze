import type { Creates } from "@daedalyze/server/protocol";
import { vendorLabel } from "../labels.ts";

/** For which vendors something new is made. */
export function VendorPicker({
  creates,
  vendors,
  onPick,
}: {
  creates: readonly Creates[];
  vendors: readonly string[];
  onPick: (vendors: string[]) => void;
}) {
  return (
    <fieldset>
      <legend>For</legend>
      {creates.map(({ vendor }) => (
        <label key={vendor}>
          <input
            type="checkbox"
            checked={vendors.includes(vendor)}
            onChange={(e) =>
              onPick(
                creates
                  .map((c) => c.vendor)
                  .filter((v) => (v === vendor ? e.target.checked : vendors.includes(v))),
              )
            }
          />
          {vendorLabel(vendor)}
        </label>
      ))}
    </fieldset>
  );
}
