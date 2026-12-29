// SPDX-License-Identifier: MIT
import React from "react";
import { createRoot } from "react-dom/client";
import { Checkbox } from "@headlessui/react";

createRoot(document.getElementById("root")).render(
  <Checkbox id="start" disabled style={{ display: "block", height: 48 }}>Alerts</Checkbox>
);
