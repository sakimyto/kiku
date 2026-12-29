// SPDX-License-Identifier: MIT
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Dialog } from "@headlessui/react";

const id = Number(location.pathname.slice(1));
if (id === 2635) document.documentElement.style.scrollBehavior = "smooth";

function Dialogs() {
  const [first, showFirst] = useState(false);
  const [second, showSecond] = useState(false);
  const [closes, setCloses] = useState(0);
  const opener = useRef(null);
  const backdrop = { position: "fixed", inset: 0 };
  const card = { position: "absolute", inset: 20, background: "white" };
  return (
    <main style={{ height: 2400 }}>
      <div style={{ height: id === 2100 || id === 2635 ? 850 : 0 }} />
      <button id="start" aria-haspopup="dialog" aria-controls="first" onClick={() => showFirst(true)}>
        Open
      </button>
      <output id="count">{closes}</output>
      <Dialog id="first" open={first} initialFocus={opener} style={backdrop}
        onClose={() => { setCloses(n => n + 1); showFirst(false); }}>
        <Dialog.Panel id="card" style={card}>
          {id === 2889 ? (
            <button ref={opener} onClick={() => showFirst(false)}>Close</button>
          ) : (
            <button id="more" ref={opener} aria-haspopup="dialog" aria-controls="second" onClick={() => showSecond(true)}>
              Add
            </button>
          )}
          <input id="entry" aria-label="Name" style={{ display: "block", height: 102 }} />
          {id === 2889 && (
            <div id="list" style={{ overflow: "auto", width: 245, height: 142 }}>
              <div id="target" style={{ width: 805, height: 100 }}>Pan</div>
            </div>
          )}
          <div id="blank" style={{ height: 196 }}>Details</div>
        </Dialog.Panel>
      </Dialog>
      <Dialog id="second" open={second} onClose={() => showSecond(false)} style={{ ...backdrop, zIndex: 5 }}>
        <Dialog.Panel id="front" style={{ ...card, inset: 60 }}>
          <button id="close" onClick={() => id === 2215 ? showFirst(false) : showSecond(false)}>Done</button>
          {id === 3796 && (
            <div id="list" style={{ overflow: "auto", height: 224, width: 236 }}>
              <div id="target" style={{ height: 1200, width: 120 }}>Scroll</div>
            </div>
          )}
        </Dialog.Panel>
      </Dialog>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Dialogs/>);
