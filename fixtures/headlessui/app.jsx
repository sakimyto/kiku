import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Menu, Dialog, Combobox, Listbox, Popover, Tab } from "@headlessui/react";
const buttons = ["A", "B", "C"];

function FilteredList() {
  const [query, setQuery] = useState("");
  const options = React.useMemo(() => ["A1", "B2", "C2"].filter((v) => v.includes(query)), [query]);
  return (
    <Combobox virtual={query ? { options } : undefined}>
      <Combobox.Input aria-label="Filter" id="start" onChange={(event) => setQuery(event.target.value)} />
      <Combobox.Options id="panel" className="filtered">
        {query
          ? ({ option }) => <Combobox.Option value={option}>{option}</Combobox.Option>
          : options.map((v) => <Combobox.Option key={v} value={v}>{v}</Combobox.Option>)}
      </Combobox.Options>
    </Combobox>
  );
}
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
      {id === 3726 ? (
        ["start", "next"].map((name, index) => (
          <Menu key={name}>
            <Menu.Button id={name}>{index ? "Edit" : "File"}</Menu.Button>
            <Menu.Items modal={false} id={name + "-menu"} style={{ position: "absolute", top: 80, left: index * 240 }}>
              {buttons.map(b => <Menu.Item key={b}><button type="button">{b}</button></Menu.Item>)}
            </Menu.Items>
          </Menu>
        ))
      ) : id === 2471 ? (
        <Menu>
          <Menu.Button id="start">Tools</Menu.Button>
          <Menu.Items id="panel">
            {["Alpha", "Bravo", "Charlie"].map((name, i) => (
              <Menu.Item key={name}>
                <button type="button" id={name}>
                  {i === 1 && <span aria-hidden="true">X</span>}{name}
                </button>
              </Menu.Item>
            ))}
          </Menu.Items>
        </Menu>
      ) : id === 3466 ? (
        <Listbox value="A" onChange={() => {}}>
          <Listbox.Button id="start">Choose</Listbox.Button>
          <section>
            <Listbox.Options id="panel" style={{ position: "absolute", top: 100 }}>
              {buttons.map(b => <Listbox.Option key={b} id={b} value={b}>{b}</Listbox.Option>)}
            </Listbox.Options>
          </section>
        </Listbox>
      ) : id === 3239 ? (
        <Popover>
          <Popover.Button id="start">Browse</Popover.Button>
          <Popover.Panel id="panel" portal>
            <a href="#profile" id="profile">Profile</a>
            <a href="#settings" id="settings">Settings</a>
          </Popover.Panel>
        </Popover>
      ) : id === 3769 ? (
        <Menu>
          <Menu.Button id="start">Tools</Menu.Button>
          <Menu.Items id="panel" style={{ height: 144, overflow: "auto" }}>
            {["A", "B", "C", "D", "E", "F"].map((item) => (
              <Menu.Item key={item}>
                <button type="button" style={{ display: "block" }}>{item}</button>
              </Menu.Item>
            ))}
          </Menu.Items>
        </Menu>
      ) : id === 3236 ? (
        <FilteredList />
      ) : id === 3791 ? (
        <Combobox immediate>
          <Combobox.Input aria-label="Filter" id="start" />
          <Combobox.Button id="toggle">Choose</Combobox.Button>
          <Combobox.Options id="panel">
            {buttons.map((item) => <Combobox.Option key={item} value={item}>{item}</Combobox.Option>)}
          </Combobox.Options>
        </Combobox>
      ) : [1673, 3766, 3768].includes(id) ? (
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
                <Tab.Panel key={b} unmount={false}>{b}</Tab.Panel>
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
              ) : id === 1511 ? (
                <Combobox value="A" onChange={() => {}}>
                  <Combobox.Input aria-label="Search" />
                  <Combobox.Options>
                    <Combobox.Option value="A">A</Combobox.Option>
                    <Combobox.Option value="B">B</Combobox.Option>
                  </Combobox.Options>
                </Combobox>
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
