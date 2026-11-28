import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";

const FIXTURES = join(import.meta.dir, "..", "fixtures");

describe("parseContractBoundary", () => {
  test("unifies DESIGN.md, Tailwind v4 @theme CSS, and kiku.contract.ts", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    expect(contract.version).toBe(1);
    expect([...contract.visual.themes] as string[]).toContain("light");
    expect([...contract.visual.themes] as string[]).toContain("dark");
    expect(contract.visual.surfaces["card"]?.["light"]?.raw).toBe("#f4f4f5");
    expect(contract.visual.surfaces["card"]?.["dark"]?.raw).toBe("#18181b");
    expect(contract.visual.inks["faint"]?.["dark"]?.raw).toBe("#52525b");
    expect([...contract.layers.order] as string[]).toEqual([
      "base",
      "sticky",
      "popover",
      "backdrop",
      "modal",
      "toast",
    ]);
    expect(contract.interactions.menu.slots["panel"]?.requiredLayer).toBe("popover");
    expect(contract.roles["button"]?.ownedProperties).toContain("background");
  });
});
