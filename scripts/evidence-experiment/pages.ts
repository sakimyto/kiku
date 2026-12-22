// SPDX-License-Identifier: MIT
// Pages whose behavior is written in the page, so the right answer needs no oracle.
const LATE = "ESCAPE_NOT_CLOSED";
const LOST = "FOCUS_NOT_RESTORED";

export interface Known {
  readonly how: string;
  readonly ms: number;
  /** What the page really does, as finding codes. */
  readonly want: string;
  /** The reason the owned clock must give when it cannot know. */
  readonly reason?: string;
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
  spinner: "setTimeout(shut,D)",
  random: "setTimeout(shut,D)",
  worker: "setTimeout(shut,D)",
  never: "",
  lost: "m.style.opacity='0';setTimeout(()=>{m.hidden=true},D)",
  focus: "m.hidden=true;setTimeout(()=>o.focus(),D)",
  leak: "shut()",
  trap: "shut()",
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
  reopens: "shut();setTimeout(reopen,D)",
  // Only the control key paints something.
  "f9-paints": "setTimeout(shut,D)",
  "others-paint": "setTimeout(shut,D)",
};

export const KNOWN: readonly Known[] = [
  ...Object.keys(FADES).flatMap(how => [200, 320, 345, 356, 400].map(ms => ({ how, ms, want: ms > 350 ? LATE : "" }))),
  { how: "silent", ms: 200, want: LATE },
  { how: "spinner", ms: 200, want: LATE },
  { how: "random", ms: 200, want: LATE, reason: "copies-differ" },
  { how: "worker", ms: 200, want: LATE, reason: "moves-in-real-time" },
  { how: "never", ms: 0, want: LATE },
  { how: "lost", ms: 200, want: LOST },
  { how: "focus", ms: 450, want: "" },
  { how: "focus", ms: 515, want: LOST },
  { how: "leak", ms: 0, want: "FOCUS_TRAP_ESCAPE" },
  { how: "trap", ms: 0, want: "" },
  { how: "stay", ms: 0, want: "FOCUS_NOT_MOVED_IN" },
  { how: "burn", ms: 600, want: LATE, reason: "page-blocked" },
  { how: "burn-keyup", ms: 600, want: LATE, reason: "page-blocked" },
  { how: "burn-message", ms: 600, want: LATE, reason: "page-blocked" },
  { how: "burn-after", ms: 600, want: LATE, reason: "page-blocked" },
  { how: "network", ms: 200, want: "", reason: "waited-on-network" },
  { how: "busy-fade", ms: 260, want: "" },
  { how: "busy-fade", ms: 385, want: LATE },
  { how: "cancel-frame", ms: 0, want: "" },
  { how: "cancel-timer", ms: 20, want: "" },
  { how: "swap-same-id", ms: 0, want: LATE },
  { how: "swap-new-id", ms: 0, want: LATE, reason: "panel-replaced" },
  { how: "swap-hidden", ms: 0, want: LATE, reason: "panel-replaced" },
  { how: "reopens", ms: 50, want: LATE },
  { how: "f9-paints", ms: 200, want: LATE },
  { how: "others-paint", ms: 200, want: LATE },
];

export const knownPage = (how: string, ms: string) => {
  const modal = ["leak", "trap", "stay"].includes(how);
  const on = how === "burn-keyup" ? "onkeyup" : "onkeydown";
  const extra: Record<string, string> = {
    trap: "m.addEventListener('keydown',e=>{if(e.key==='Tab')e.preventDefault()})",
    worker:
      "new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),20)']))).onmessage=()=>{const s=document.querySelector('.box').style;s.left=(parseFloat(s.left)+3)%300+'px'}",
    random: "document.body.style.background='hsl('+Math.random()*360+' 80% 60%)'",
    "f9-paints": "m.addEventListener('keydown',e=>{if(e.key==='F9')document.body.style.background='red'})",
    "others-paint": "m.addEventListener('keydown',e=>{if(e.key!=='Escape')document.body.style.background='red'})",
  };
  return `<!doctype html><html lang="en"><title>t</title><style>body{margin:0;font:16px sans-serif}button{min-width:80px;min-height:44px}
#m,#n{position:absolute;top:60px;left:8px;width:200px;background:#fff;border:1px solid #111;padding:8px;transition:opacity ${ms}ms linear}#m[hidden]{display:none}@keyframes bye{to{opacity:0}}.bye{animation:bye ${ms}ms linear forwards}
@keyframes spin{to{rotate:360deg}}.spin{position:absolute;top:300px;left:300px;width:40px;height:40px;background:linear-gradient(90deg,#000,#fff);animation:spin 1s linear infinite}</style>
<button id="o" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="m">Open</button><div id="m" ${modal ? 'role="dialog" aria-modal="true"' : 'role="menu"'} hidden><button${modal ? "" : ' role="menuitem"'}>One</button></div><button>After</button>${how === "spinner" ? '<div class="spin"></div>' : how === "worker" ? '<div class="box" style="position:absolute;top:300px;left:0px;width:40px;height:40px;background:#000"></div>' : ""}
<script>const D=${ms},o=document.getElementById('o'),m=document.getElementById('m'),shut=()=>{m.hidden=true;o.focus()},reopen=()=>{m.hidden=false;m.firstChild.focus()},real=()=>new Event('x').timeStamp,burn=()=>{const t=real();while(real()-t<D);};
o.onclick=()=>{m.hidden=false;${how === "stay" ? "" : "m.firstChild.focus()"}};
${how === "stay" ? "o" : "m"}.${on}=e=>{if(e.key==='Escape'){${FADES[how] ?? OTHERS[how]}}};${extra[how] ?? ""}</script></html>`;
};

/** Panels under a clip, with the thickness in CSS pixels that the page really loses. `null` means it cannot be measured. */
export const CLIPS: readonly { name: string; lost: number | null; html: string }[] = [
  ["opaque", 60, "", ""],
  ["panel at 40% opacity", 60, "", "opacity:.4"],
  ["ancestor at 40% opacity", 60, "opacity:.4", ""],
  ["ancestor at 2% opacity", null, "opacity:.02", ""],
  ["lost part at 20% opacity", null, "", "mask-image:linear-gradient(#000 35px,rgb(0 0 0/.2) 35px)"],
  ["not clipped", 0, "height:200px", ""],
  ["below the viewport", null, "margin-top:2000px", ""],
].map(([name, lost, outer, panel]) => ({
  name: name as string,
  lost: lost as number | null,
  html: `<!doctype html><title>t</title><div style="overflow:clip;height:40px;${outer}"><div id=m style="width:100px;height:100px;background:black;${panel}"></div></div>`,
}));
