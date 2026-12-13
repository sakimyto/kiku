import React from "react";
import { createRoot } from "react-dom/client";
import * as Tabs from "@radix-ui/react-tabs";

const [mode, orientation, dir, count, start, skip] = location.pathname.slice(1).split("/");
const items = Array.from({ length: Number(count) }, (_, index) => String(index));
const disabled = items.filter((item) => item !== start).slice(0, Number(skip));
createRoot(document.getElementById("root")).render(
  <Tabs.Root activationMode={mode} orientation={orientation} dir={dir} defaultValue={start}>
    <Tabs.List aria-label="Sections">
      {items.map((value) => (
        <Tabs.Trigger key={value} data-index={value} value={value} disabled={disabled.includes(value)}>
          Item {value}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
    {items.map((value) => (
      <Tabs.Content key={value} value={value}>
        Panel {value}
      </Tabs.Content>
    ))}
  </Tabs.Root>
);
