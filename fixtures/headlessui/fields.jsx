// SPDX-License-Identifier: MIT
import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Combobox, Listbox } from "@headlessui/react";

const id = Number(location.pathname.slice(1));
const rows = Array.from({ length: 100 }, (_, i) => "Row " + (i + 1));

function Fields() {
  const [value, change] = useState(id === 3785 ? "Alpha" : null);
  const [open, toggle] = useState(false);
  const [inputs, increment] = useState(0);
  const [query, search] = useState("");
  const filtered = React.useMemo(() => rows.filter(row => row.includes(query)), [query]);

  // Both releases disable the built-in Escape handler along with the input.
  // Cancel the disabled state and return focus after the library's own handoff.
  const button = React.useRef(null);
  React.useEffect(() => {
    if (id !== 2610 || !open) return;
    function cancel(event) {
      if (event.key !== "Escape") return;
      flushSync(() => toggle(false));
      button.current.click();
      requestAnimationFrame(() => requestAnimationFrame(() => button.current.focus()));
    }
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [open]);

  if (id === 2626) {
    return (
      <form>
        <Listbox name="items" defaultValue={["A"]} multiple>
          {({ value }) => <>
            <Listbox.Button id="start">{value.join(",")}</Listbox.Button>
            <Listbox.Options>
              <Listbox.Option value="A">Alpha</Listbox.Option>
              <Listbox.Option value="B">Bravo</Listbox.Option>
            </Listbox.Options>
          </>}
        </Listbox>
        <button id="reset" type="reset">Reset</button>
      </form>
    );
  }
  if (id === 2610 || id === 2712) {
    return (
      <>
        <Combobox disabled={id === 2610 && open}>
          <Combobox.Input className="search" aria-label="Find" />
          <Combobox.Button ref={button} id="start" onClick={e => toggle(e.currentTarget.getAttribute("aria-expanded") !== "true")}>
            Choose
          </Combobox.Button>
          <Combobox.Options><Combobox.Option value="A">Alpha</Combobox.Option></Combobox.Options>
        </Combobox>
        <button id="next">Next</button>
      </>
    );
  }
  if (id === 3755) {
    return (
      <Listbox value={0} onChange={() => {}}>
        <Listbox.Button id="start">Pick</Listbox.Button>
        <Listbox.Options style={{ position: "absolute", top: 0, left: 0, padding: 0, margin: 0 }}>
          <Listbox.Option value={0}>Alpha</Listbox.Option>
          <Listbox.Option value={1}>Bravo</Listbox.Option>
        </Listbox.Options>
      </Listbox>
    );
  }

  const virtual = id === 3734;
  const props = virtual ? { virtual: { options: filtered } } : id === 3792 ? { immediate: open } : {};
  const field = (
    <Combobox value={value} onChange={change} {...props}>
      <Combobox.Input aria-label="Find" className="search" displayValue={v => v ?? (id === 3785 ? "Empty" : "")}
        onChange={event => virtual ? search(event.target.value) : increment(n => n + 1)} />
      <Combobox.Button className="picker">Choose</Combobox.Button>
      <Combobox.Options style={{ height: 145, overflowY: "auto", padding: 0, margin: 0 }}>
        {virtual
          ? ({ option }) => <Combobox.Option value={option}>{option}</Combobox.Option>
          : ["Alpha", "Bravo", "Charlie"].map(x => <Combobox.Option key={x} value={x}>{x}</Combobox.Option>)}
      </Combobox.Options>
    </Combobox>
  );
  return (
    <main id="start" style={id === 3795 ? { height: 2600, paddingTop: 240 } : {}}>
      {field}
      <button id="reset" onClick={() => { change(null); toggle(true); }}>Reset</button>
      <output id="value">{value ?? "Empty"}</output>
      <output id="inputs">{inputs}</output>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Fields/>);
