// SPDX-License-Identifier: MIT
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Disclosure, Menu, Popover, RadioGroup, Switch, Tab } from "@headlessui/react";

const id = Number(location.pathname.slice(1));
function Controls() {
  const [changed, update] = useState(false);
  const [count, setCount] = useState(0);
  const increment = () => setCount(n => n + 1);
  const calls = <output id="calls">{count}</output>;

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
