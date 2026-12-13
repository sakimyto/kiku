import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Menu, Dialog, Combobox, Listbox, Tab } from "@headlessui/react";
const buttons = ["A", "B", "C"];
function DeferredOptions() {
  const [ready, setReady] = useState(false);
  React.useEffect(() => {
    setReady(true);
  }, []);
  return (
    ready &&
    buttons.map((b) => (
      <Listbox.Option key={b} id={b} value={b}>
        {b}
      </Listbox.Option>
    ))
  );
}

function ChildPanel() {
  const [open, setOpen] = useState(false);
  const trigger = React.useRef(null);
  return (
    <>
      <button
        id="inside"
        ref={trigger}
        aria-haspopup="menu"
        aria-controls="child"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        Options
      </button>
      {open && (
        <div id="child" role="menu" aria-label="Options">
          <button
            id="item"
            role="menuitem"
            autoFocus
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setOpen(false);
              trigger.current.focus();
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

function App() {
  const opener = React.useRef(null);
  const [show, set] = useState(false);
  const [value, setValue] = useState("abcd");
  const [reverse, swap] = useState(false);
  const [selected, select] = useState(1);
  const [calls, increment] = useState(0);
  const order = reverse ? [...buttons].reverse() : buttons;
  const id = Number(location.pathname.slice(1));
  return (
    <main>
      <button id="before">Before</button>
      {[1673, 3766, 3768].includes(id) ? (
        <Menu>
          <Menu.Button id="start">Options</Menu.Button>
          <Menu.Items id="panel" unmount={id !== 3766}>
            {buttons.map((b) => (
              <Menu.Item key={b}>
                <button id={b} onClick={() => increment((n) => n + 1)}>
                  {b}
                </button>
              </Menu.Item>
            ))}
          </Menu.Items>
        </Menu>
      ) : id === 3721 ? (
        <Listbox>
          <Listbox.Button id="start">Select</Listbox.Button>
          <Listbox.Options transition id="panel">
            <DeferredOptions />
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
          <button
            id="swap"
            onClick={() => {
              swap(!reverse);
              select(2 - selected);
            }}
          >
            Order
          </button>
          <Tab.Group selectedIndex={selected} onChange={select}>
            <Tab.List>
              {order.map((b) => (
                <Tab key={b} id={b}>
                  {b}
                </Tab>
              ))}
            </Tab.List>
            <Tab.Panels>
              {order.map((b) => (
                <Tab.Panel key={b}>{b}</Tab.Panel>
              ))}
            </Tab.Panels>
          </Tab.Group>
          <output id="index">{selected}</output>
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
            <button
              ref={opener}
              aria-haspopup="dialog"
              aria-controls="panel"
              id="start"
              onClick={() => set(true)}
            >
              Show
            </button>
          )}
          <Dialog
            ref={(node) => {
              // Older releases generate their own id even when given one.
              if (node) opener.current?.setAttribute("aria-controls", node.id);
            }}
            open={show}
            onClose={() => set(false)}
            id="panel"
          >
            <Dialog.Panel>
              <Dialog.Title>Options</Dialog.Title>
              {id === 1424 ? (
                <ChildPanel />
              ) : id === 3389 ? (
                <details>
                  <summary id="inside">Details</summary>More
                </details>
              ) : (
                <button id="inside">Stay here</button>
              )}
            </Dialog.Panel>
          </Dialog>
        </>
      )}
      <button id="after">After</button>
      {id === 3766 && <output id="calls">{calls}</output>}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
