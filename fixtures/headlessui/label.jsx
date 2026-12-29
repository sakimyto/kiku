// SPDX-License-Identifier: MIT
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Checkbox, Field, Label } from "@headlessui/react";

function Consent() {
  const [checked, toggle] = useState(false);
  return (
    <Field>
      <Checkbox id="check" checked={checked} onChange={toggle} />
      <Label>Confirm <a id="start" href="#terms">Terms</a></Label>
    </Field>
  );
}

createRoot(document.getElementById("root")).render(<Consent/>);
