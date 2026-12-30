// SPDX-License-Identifier: MIT
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Dialog, Disclosure, Menu, Popover, RadioGroup, Switch, Tab } from "@headlessui/react";

const id = Number(location.pathname.slice(1));
function Controls() {
  const [changed, update] = useState(false);
  const [count, setCount] = useState(0);
  const increment = () => setCount(n => n + 1);
  const calls = <output id="calls">{count}</output>;

  if (id === 2890) {
    return <Switch as="input" type="checkbox" id="start" aria-label="Alerts" aria-disabled="true"
      style={{ width: 64, height: 48 }} checked={changed} onChange={update} />;
  }
  if (id === 2293) {
    return (
      <Popover>
        <Popover.Button id="start">Parent</Popover.Button>
        <Popover.Panel>
          <Popover>
            <Popover.Button>Child</Popover.Button>
            <Popover.Panel id="panel">Nested</Popover.Panel>
          </Popover>
        </Popover.Panel>
      </Popover>
    );
  }
  if (id === 2674) {
    return (
      <Tab.Group>
        <Tab.List><Tab id="start">First</Tab><Tab style={{ position: "absolute", top: 1400 }}>Second</Tab></Tab.List>
        <Tab.Panels><Tab.Panel>Alpha</Tab.Panel><Tab.Panel>Beta</Tab.Panel></Tab.Panels>
      </Tab.Group>
    );
  }
  if (id === 3218) {
    return (
      <main style={{ height: 3000, paddingTop: 1100 }}>
        <button id="start" onClick={() => update(true)}>Show</button>
        <Dialog open={changed} onClose={update}>
          <Dialog.Panel><button onClick={() => update(false)}>Close</button></Dialog.Panel>
        </Dialog>
      </main>
    );
  }
  if (id === 2093) {
    return (
      <>
        <button id="outside" tabIndex={1}>Outside</button>
        <button id="start" onClick={() => update(true)}>Open</button>
        <Dialog open={changed} onClose={() => update(false)}>
          <Dialog.Panel>
            <button id="first" tabIndex={2}>First</button>
            <button id="last">Last</button>
          </Dialog.Panel>
        </Dialog>
      </>
    );
  }
  if (id === 2213 || id === 2708) {
    const props = id === 2213 ? { selectedIndex: count, onChange: () => setCount(count - 1) } : {};
    return (
      <Tab.Group {...props}>
        <Tab.List><Tab id="start">A</Tab><Tab>B</Tab></Tab.List>
        <Tab.Panels><Tab.Panel>Alpha</Tab.Panel><Tab.Panel>Beta</Tab.Panel></Tab.Panels>
      </Tab.Group>
    );
  }
  if (id === 3037 || id === 1887) {
    const names = changed ? ["A", "Q", "B", "C"] : ["A", "B", "C"];
    return (
      <>
        <button id="start" onClick={() => update(true)}>Insert</button>
        <Tab.Group selectedIndex={1} onChange={increment}>
          <Tab.List>{names.map(x => <Tab key={x}>{x}</Tab>)}</Tab.List>
          <Tab.Panels>{names.map(x => <Tab.Panel key={x}>{x}</Tab.Panel>)}</Tab.Panels>
        </Tab.Group>
        {calls}
      </>
    );
  }
  if (id === 1835) {
    return (
      <fieldset id="start" disabled>
        <RadioGroup value={count} onChange={setCount}>
          <RadioGroup.Option value={1}>One</RadioGroup.Option>
          <RadioGroup.Option value={2}>Two</RadioGroup.Option>
        </RadioGroup>
        {calls}
      </fieldset>
    );
  }
  if (id === 2265 || id === 2613) {
    return (
      <form onSubmit={e => { e.preventDefault(); increment(); }}>
        <Switch.Group>
          <Switch.Label id="name">Notifications</Switch.Label>
          <Switch id="start" checked={changed} onChange={update}>Toggle</Switch>
        </Switch.Group>
        {calls}
      </form>
    );
  }
  if (id === 3465) {
    return (
      <Disclosure>
        <Disclosure.Button id="start">Show</Disclosure.Button>
        <Disclosure.Panel>
          <Disclosure defaultOpen>
            <Disclosure.Button>More</Disclosure.Button>
            <Disclosure.Panel><Disclosure.Button className="dismiss">Hide</Disclosure.Button></Disclosure.Panel>
          </Disclosure>
        </Disclosure.Panel>
      </Disclosure>
    );
  }
  if (id === 2485 || id === 3266) {
    return (
      <main style={{ height: 2250 }}>
        <Popover>
          <Popover.Button id="start">Open</Popover.Button>
          <Popover.Panel><a href="#inside">Panel</a></Popover.Panel>
        </Popover>
        <iframe title="Other frame" srcDoc="<button>Second</button>" />
        <div id="pad" style={{ height: 880 }} />
      </main>
    );
  }
  return (
    <main id="start">
      <Menu>
        <Menu.Button>More</Menu.Button>
        <Menu.Items style={{ position: "absolute", top: 60, left: 0, width: 190, height: 100, overflowY: "auto" }}>
          {["Alpha", "Bravo", "Charlie", "Delta"].map(x => (
            <Menu.Item as="button" key={x} style={{ display: "block", height: 50, width: 180 }}>{x}</Menu.Item>
          ))}
        </Menu.Items>
      </Menu>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Controls/>);
