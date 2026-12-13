import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Menu, Dialog, Combobox, Listbox, Tab } from "@headlessui/react";
const buttons = ["A", "B", "C"];
function App() {
  const [show, set] = useState(false);
  const [value, setValue] = useState("abcd");
  const [reverse, swap] = useState(false);
  const id = Number(location.pathname.slice(1));
  return (
    <main>
      <button id="before">Before</button>
      {id === 1673 ? (
        <Menu>
          <Menu.Button id="start">Options</Menu.Button>
          <Menu.Items id="panel">
            {buttons.map((b) => (
              <Menu.Item key={b}>
                <button id={b}>{b}</button>
              </Menu.Item>
            ))}
          </Menu.Items>
        </Menu>
      ) : id === 3721 ? (
        <Listbox>
          <Listbox.Button id="start">Select</Listbox.Button>
          <Listbox.Options transition id="panel">
            {buttons.map((b) => (
              <Listbox.Option key={b} id={b} value={b}>
                {b}
              </Listbox.Option>
            ))}
          </Listbox.Options>
        </Listbox>
      ) : id === 3798 ? (
        <Combobox value={value} onChange={setValue}>
          <Combobox.Input aria-label="Filter" id="start" onChange={(e) => setValue(e.target.value)} />
          <Combobox.Options id="panel">
            <Combobox.Option value="abcd">abcd</Combobox.Option>
          </Combobox.Options>
        </Combobox>
      ) : id === 2145 ? (
        <>
          <button id="swap" onClick={() => swap(!reverse)}>
            Order
          </button>
          <Tab.Group>
            <Tab.List>
              {(reverse ? ["A", "C"] : buttons).map((b) => (
                <Tab key={b} id={b}>
                  {b}
                </Tab>
              ))}
            </Tab.List>
            <Tab.Panels>
              {(reverse ? ["A", "C"] : buttons).map((b) => (
                <Tab.Panel key={b}>{b}</Tab.Panel>
              ))}
            </Tab.Panels>
          </Tab.Group>
        </>
      ) : (
        <>
          {id === 3704 ? (
            <svg
              id="start"
              aria-haspopup="dialog"
              aria-controls="panel"
              tabIndex={0}
              width="72"
              height="60"
              onClick={() => set(true)}
            >
              <rect width="72" height="60" />
            </svg>
          ) : (
            <button aria-haspopup="dialog" aria-controls="panel" id="start" onClick={() => set(true)}>
              Show
            </button>
          )}
          <Dialog open={show} onClose={() => set(false)} id="panel">
            <Dialog.Panel>
              <Dialog.Title>Options</Dialog.Title>
              <button
                id="inside"
                onKeyDown={(e) => {
                  if (id === 1424 && e.key === "Escape") e.preventDefault();
                }}
              >
                Stay here
              </button>
            </Dialog.Panel>
          </Dialog>
        </>
      )}
      <button id="after">After</button>
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
