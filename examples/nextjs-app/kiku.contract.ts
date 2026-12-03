import { defineContract } from "@sakimyto/kiku";

export default defineContract({
  roles: {
    panel: { base: ["grid", "gap-4", "p-4"], ownedProperties: ["display", "gap", "padding"] },
  },
});
