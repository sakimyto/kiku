// SPDX-License-Identifier: MIT
// Pages whose behavior is written in the page, so the right answer needs no oracle.
const LATE = "ESCAPE_NOT_CLOSED";
const LOST = "FOCUS_NOT_RESTORED";

export interface Known {
  readonly how: string;
  readonly ms: number;
  /** What the page really does, as finding codes. */
  readonly want: string;
  /** Why each clock may leave the Escape rule open. Any other "unknown" is an error. */
  readonly real?: readonly string[];
  readonly owned?: readonly string[];
}

// Each has a visible fade of D ms and closes when it ends.
export const FADES: Record<string, string> = {
  transitionend: "m.addEventListener('transitionend',shut,{once:true});m.style.opacity='0'",
  animationend: "m.addEventListener('animationend',shut,{once:true});m.classList.add('bye')",
  onfinish: "m.animate([{opacity:1},{opacity:0}],D).onfinish=shut",
  finished: "m.animate([{opacity:1},{opacity:0}],D).finished.then(shut)",
  timer: "m.style.opacity='0';setTimeout(shut,D)",
  // Closes early but blocks the page for 100 ms, so nobody can see the close before D.
  stall: "m.style.opacity='0';setTimeout(()=>{shut();const e=performance.now()+100;while(performance.now()<e);},D-100)",
};

const OTHERS: Record<string, string> = {
  silent: "setTimeout(shut,D)",
  // Feedback without a mutation, an animation or a move of focus out of the panel.
  "value-late": "setTimeout(()=>{m.firstChild.value='Cancelled'},D-40);setTimeout(shut,D)",
  // Closes from a frame callback, just before that frame is painted.
  "silent-frame": "const t=performance.now(),f=()=>performance.now()-t<D?requestAnimationFrame(f):shut();f()",
  // The page holds back every frame callback until it has closed.
  "held-frames":
    "const raf=window.requestAnimationFrame;window.requestAnimationFrame=f=>setTimeout(()=>raf.call(window,f),D+50);setTimeout(shut,D)",
  spinner: "setTimeout(shut,D)",
  "spinner-fade": FADES.timer!,
  random: "setTimeout(shut,D)",
  worker: "setTimeout(shut,D)",
  never: "",
  lost: "m.style.opacity='0';setTimeout(()=>{m.hidden=true},D)",
  focus: "m.hidden=true;setTimeout(()=>o.focus(),D)",
  leak: "shut()",
  trap: "shut()",
  // Shift+Tab is held inside, but Tab leaves after the last of eight buttons.
  "leaks-at-end": "shut()",
  "late-entry": "shut()",
  // A counter elsewhere on the page changes every 120 or 400 ms.
  "counter-120": "setTimeout(shut,D)",
  "counter-400": "setTimeout(shut,D)",
  stay: "shut()",
  // Real time the owned clock cannot see.
  burn: "burn();shut()",
  "burn-keyup": "burn();shut()",
  "burn-message": "const c=new MessageChannel();c.port1.onmessage=()=>{burn();shut()};c.port2.postMessage(0)",
  "burn-after": "shut();burn()",
  network: "m.style.opacity='0.5';fetch('/wait/'+D).then(shut)",
  // The page is busy from D - 60 to D + 40 ms on its own clock while a fade of D ms plays, so the close comes at D + 40.
  "busy-fade":
    "const t=performance.now();setTimeout(()=>{while(performance.now()-t<D+40);},D-60);m.animate([{opacity:1},{opacity:0}],D).finished.then(shut)",
  // The second callback is cancelled by the first, which is due at the same instant.
  "cancel-frame": "requestAnimationFrame(()=>{cancelAnimationFrame(id);shut()});const id=requestAnimationFrame(reopen)",
  "cancel-timer": "setTimeout(()=>{clearTimeout(id);shut()},D);const id=setTimeout(()=>{shut();reopen()},D)",
  // The menu the user sees stays open, but it is no longer the element that was opened.
  "swap-same-id": "m.replaceWith(m.cloneNode(true));o.focus()",
  "swap-new-id": "const c=m.cloneNode(true);c.id='n';m.replaceWith(c);o.focus()",
  "swap-hidden": "const c=m.cloneNode(true);c.id='n';m.after(c);shut()",
  // Closed for good, but another menu appears elsewhere.
  "opens-another":
    "shut();const c=m.cloneNode(true);c.id='n';c.hidden=false;c.firstChild.textContent='Undo';c.style.top='300px';m.after(c)",
  "swap-roleless": "const c=m.cloneNode(true);c.id='n';c.removeAttribute('role');m.replaceWith(c);o.focus()",
  // Gone from the screen, although the element is neither hidden nor empty.
  "slides-out": "m.style.transform='translateX(-400px)';o.focus()",
  "clip-path": "m.style.clipPath='inset(100%)';o.focus()",
  "clipped-away": "m.parentNode.style.height=0;o.focus()",
  reopens: "shut();setTimeout(reopen,D)",
  // The page cancels the second frame callback in a microtask of the first. The clocks can agree on the close and differ in the rest.
  "microtask-focus":
    "let ok=true;requestAnimationFrame(()=>queueMicrotask(()=>cancelAnimationFrame(id)));const id=requestAnimationFrame(()=>ok=false);m.animate([{opacity:1},{opacity:.3}],D).finished.then(()=>{m.hidden=true;(ok?o:x).focus()})",
  "microtask-lost":
    "let ok=false;requestAnimationFrame(()=>queueMicrotask(()=>cancelAnimationFrame(id)));const id=requestAnimationFrame(()=>ok=true);m.animate([{opacity:1},{opacity:.3}],D).finished.then(()=>{m.hidden=true;(ok?o:x).focus()})",
  "microtask-paint":
    "m.dataset.state='closing';requestAnimationFrame(()=>queueMicrotask(()=>cancelAnimationFrame(id)));const id=requestAnimationFrame(()=>m.style.background='red');setTimeout(shut,D)",
  "swap-shadow":
    "const h=document.createElement('div');document.body.append(h);h.attachShadow({mode:'open'}).append(m.cloneNode(true));m.remove();o.focus()",
  // Focus never entered the menu, so it was on the trigger all along and left when the menu closed.
  "leaves-trigger": "m.hidden=true;x.focus()",
  "returns-then-leaves": "shut();setTimeout(()=>x.focus(),D)",
  "f9-undone": "setTimeout(shut,D)",
  // Only the control key paints something.
  "f9-paints": "setTimeout(shut,D)",
  "others-paint": "setTimeout(shut,D)",
};

// The browser's own clock cannot settle a close near 350 ms, and a slow computer may miss the pictures of a short fade.
const NEAR = ["too-close-to-call", "paint-undersampled"];
// Firefox and WebKit stream about 25 pictures a second, so they can prove feedback but not silence.
const PICTURES = ["paint-undersampled"];
const REPLACED = { real: ["panel-unclear"], owned: ["panel-unclear"] };
const BLOCKED = { real: ["too-close-to-call"], owned: ["page-blocked"] };

export const KNOWN: readonly Known[] = [
  ...Object.keys(FADES).flatMap(how =>
    [200, 320, 345, 356, 400].map(ms => ({ how, ms, want: ms > 350 ? LATE : "", real: NEAR })),
  ),
  { how: "silent", ms: 200, want: LATE, real: PICTURES },
  { how: "silent-frame", ms: 200, want: LATE, real: PICTURES },
  { how: "held-frames", ms: 200, want: LATE, real: PICTURES },
  { how: "value-late", ms: 200, want: "", real: PICTURES, owned: ["copies-differ", "moves-in-real-time"] },
  { how: "spinner", ms: 200, want: LATE, real: ["background-moves"] },
  // Feedback that the recorder cannot tell from the spinner. Calling it silent would be a false error.
  { how: "spinner-fade", ms: 200, want: "", real: ["background-moves"] },
  { how: "random", ms: 200, want: LATE, real: ["copies-differ"], owned: ["copies-differ"] },
  { how: "counter-120", ms: 200, want: LATE, real: ["background-moves"] },
  { how: "counter-400", ms: 300, want: LATE, real: ["background-moves"] },
  { how: "worker", ms: 200, want: LATE, real: ["background-moves"], owned: ["moves-in-real-time"] },
  { how: "never", ms: 0, want: LATE },
  { how: "lost", ms: 200, want: LOST, real: NEAR },
  { how: "focus", ms: 450, want: "" },
  { how: "focus", ms: 515, want: LOST, real: ["too-close-to-call"] },
  { how: "leak", ms: 0, want: "FOCUS_TRAP_ESCAPE" },
  { how: "trap", ms: 0, want: "" },
  { how: "leaks-at-end", ms: 0, want: "FOCUS_TRAP_ESCAPE" },
  { how: "late-entry", ms: 200, want: "" },
  { how: "stay", ms: 0, want: "FOCUS_NOT_MOVED_IN" },
  { how: "burn", ms: 600, want: LATE, ...BLOCKED },
  { how: "burn-keyup", ms: 600, want: LATE, ...BLOCKED },
  { how: "burn-message", ms: 600, want: LATE, ...BLOCKED },
  { how: "burn-after", ms: 600, want: LATE, ...BLOCKED },
  { how: "network", ms: 200, want: "", real: NEAR, owned: ["waited-on-network"] },
  { how: "busy-fade", ms: 260, want: "", real: NEAR },
  { how: "busy-fade", ms: 385, want: LATE, real: NEAR },
  { how: "cancel-frame", ms: 0, want: "" },
  { how: "cancel-timer", ms: 20, want: "" },
  { how: "swap-same-id", ms: 0, want: LATE },
  { how: "swap-new-id", ms: 0, want: LATE, ...REPLACED },
  { how: "swap-hidden", ms: 0, want: LATE, ...REPLACED },
  { how: "swap-roleless", ms: 0, want: LATE, ...REPLACED },
  { how: "slides-out", ms: 0, want: "", ...REPLACED },
  { how: "clip-path", ms: 0, want: "", ...REPLACED },
  { how: "clipped-away", ms: 0, want: "", ...REPLACED },
  { how: "opens-another", ms: 0, want: "", ...REPLACED },
  { how: "reopens", ms: 50, want: LATE },
  { how: "reopens", ms: 180, want: LATE },
  { how: "microtask-focus", ms: 345, want: "", real: NEAR },
  { how: "microtask-lost", ms: 345, want: LOST, real: NEAR },
  { how: "microtask-paint", ms: 200, want: LATE, real: PICTURES },
  { how: "swap-shadow", ms: 0, want: LATE, ...REPLACED },
  { how: "leaves-trigger", ms: 0, want: LOST },
  { how: "returns-then-leaves", ms: 50, want: LOST },
  { how: "f9-undone", ms: 200, want: LATE, real: PICTURES },
  { how: "f9-paints", ms: 200, want: LATE, real: PICTURES },
  { how: "others-paint", ms: 200, want: LATE, real: PICTURES },
];

const COUNTER =
  "{let n=1;const p=document.createElement('p');p.style.cssText='position:absolute;top:300px;left:300px;font-size:40px';document.body.append(p);setInterval(()=>p.textContent=n*=7,+HOW.split('-')[1])}";

export const knownPage = (how: string, ms: string) => {
  const modal = ["leak", "trap", "stay", "leaks-at-end", "late-entry"].includes(how);
  const on = how === "burn-keyup" ? "onkeyup" : "onkeydown";
  const extra: Record<string, string> = {
    trap: "m.addEventListener('keydown',e=>{if(e.key==='Tab')e.preventDefault()})",
    "leaks-at-end":
      "for(let i=0;i<7;i++)m.append(m.firstChild.cloneNode(true));m.addEventListener('keydown',e=>{if(e.key==='Tab'&&e.shiftKey)e.preventDefault()})",
    "late-entry":
      "m.addEventListener('keydown',e=>{if(e.key==='Tab')e.preventDefault()});o.addEventListener('click',()=>setTimeout(()=>m.firstChild.focus(),D))",
    "counter-120": COUNTER,
    "counter-400": COUNTER,
    worker:
      "new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),20)']))).onmessage=()=>{const s=document.querySelector('.box').style;s.left=(parseFloat(s.left)+3)%300+'px'}",
    random: "document.body.style.background='hsl('+Math.random()*360+' 80% 60%)'",
    "f9-undone": "document.addEventListener('keydown',e=>{document.body.style.background=e.key==='F9'?'red':''},true)",
    "f9-paints": "m.addEventListener('keydown',e=>{if(e.key==='F9')document.body.style.background='red'})",
    "others-paint": "m.addEventListener('keydown',e=>{if(e.key!=='Escape')document.body.style.background='red'})",
  };
  return `<!doctype html><html lang="en"><title>t</title><style>body{margin:0;font:16px sans-serif}button{min-width:80px;min-height:44px}
#m,#n{position:absolute;top:60px;left:8px;width:200px;background:#fff;border:1px solid #111;padding:8px;transition:opacity ${ms}ms linear}#m[hidden]{display:none}@keyframes bye{to{opacity:0}}.bye{animation:bye ${ms}ms linear forwards}
@keyframes spin{to{rotate:360deg}}.spin{position:absolute;top:300px;left:300px;width:40px;height:40px;background:linear-gradient(90deg,#000,#fff);animation:spin 1s linear infinite}</style>
<button id="o" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="m">Open</button>${how === "clipped-away" ? '<div style="position:absolute;top:50px;left:0;width:400px;height:150px;overflow:hidden">' : ""}<div id="m" ${modal ? 'role="dialog" aria-modal="true"' : 'role="menu"'} hidden>${how === "value-late" ? '<input value="Search">' : `<button${modal ? "" : ' role="menuitem"'}>One</button>`}</div>${how === "clipped-away" ? "</div>" : ""}<button id="x">After</button>${how.startsWith("spinner") ? '<div class="spin"></div>' : how === "worker" ? '<div class="box" style="position:absolute;top:300px;left:0px;width:40px;height:40px;background:#000"></div>' : ""}
<script>const D=${ms},HOW='${how}',o=document.getElementById('o'),m=document.getElementById('m'),x=document.getElementById('x'),shut=()=>{m.hidden=true;o.focus()},reopen=()=>{m.hidden=false;m.firstChild.focus()},real=()=>new Event('x').timeStamp,burn=()=>{const t=real();while(real()-t<D);};
o.onclick=()=>{m.hidden=false;${["stay", "leaves-trigger", "late-entry"].includes(how) ? "" : "m.firstChild.focus()"}};
${["stay", "leaves-trigger"].includes(how) ? "o" : "m"}.${on}=e=>{if(e.key==='Escape'){${FADES[how] ?? OTHERS[how]}}};${extra[how] ?? ""}</script></html>`;
};

/** Panels under a clip, with the thickness in CSS pixels that the page really loses. `null` means it cannot be measured. */
export const CLIPS: readonly { name: string; lost: number | null; html: string }[] = [
  ["opaque", 60, "", ""],
  ["panel at 40% opacity", 60, "", "opacity:.4"],
  ["ancestor at 40% opacity", 60, "opacity:.4", ""],
  ["ancestor at 2% opacity", null, "opacity:.02", ""],
  ["lost part at 20% opacity", null, "", "mask-image:linear-gradient(#000 35px,rgb(0 0 0/.2) 35px)"],
  ["lost part at 5% opacity", null, "", "mask-image:linear-gradient(#000 40px,rgb(0 0 0/.05) 40px)"],
  ["not clipped", 0, "height:200px", ""],
  ["below the viewport", null, "margin-top:2000px", ""],
].map(([name, lost, outer, panel]) => ({
  name: name as string,
  lost: lost as number | null,
  html: `<!doctype html><title>t</title><div style="overflow:clip;height:40px;${outer}"><div id=m style="width:100px;height:100px;background:black;${panel}"></div></div>`,
}));
