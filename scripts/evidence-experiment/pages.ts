// SPDX-License-Identifier: MIT
// Pages whose behavior is written in the page, so the right answer needs no oracle.
const LATE = "ESCAPE_NOT_CLOSED";
const LOST = "FOCUS_NOT_RESTORED";
const ESCAPED = "FOCUS_TRAP_ESCAPE";
const OUTSIDE = "FOCUS_NOT_MOVED_IN";

type Open = Readonly<Record<string, readonly string[]>>;
export interface Known {
  readonly how: string;
  readonly ms: number;
  /** What the page really does, as finding codes. */
  readonly want: string;
  /** Which rules may stay open, and for which reasons. Any other "unknown" is an error. */
  readonly open?: Open;
  /** The same for Firefox and WebKit, which stream about 25 pictures a second and miss short changes. */
  readonly slow?: Open;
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
  // The page is busy, so nobody can say when it would have closed.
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
  // The copy looks different, or stays only for a while.
  "swap-red":
    "const c=m.cloneNode(true);c.id='n';c.removeAttribute('role');c.style.background='red';m.replaceWith(c);o.focus()",
  ghost: "const c=m.cloneNode(true);c.id='n';c.removeAttribute('role');m.after(c);shut();setTimeout(()=>c.remove(),D)",
  // Gone from the screen on a page that changes behind it, for good or until the element is hidden.
  "slides-red": "m.style.transform='translateX(-400px)';document.body.style.background='red';o.focus()",
  "slides-then-hides": "m.style.transform='translateX(-400px)';document.body.style.background='red';setTimeout(shut,D)",
  // Closes after the frame's layout, so the page is still open when the recorder looks and closed in the picture.
  "late-observer": "setTimeout(()=>new ResizeObserver(shut).observe(m),D)",
  // Feedback that an extra element at the end of the page, or a stamp in its corner, would hide.
  "last-child": "m.classList.add('closing');setTimeout(shut,D)",
  corner:
    "const c=document.createElement('i');c.style.cssText='position:fixed;left:0;bottom:0;width:125px;height:16px;background:#000';document.body.append(c);setTimeout(shut,D)",
  // Every key flashes the page for 75 ms.
  "any-key-flash": "setTimeout(shut,D)",
  "editable-leak": "shut()",
  "date-leak": "shut()",
  "late-leak": "shut()",
  "returns-focus": "shut()",
  "tab-closes": "shut()",
  "entry-stolen": "shut()",
  "blur-on-tab": "shut()",
  "banner-first": "shut()",
  "two-panels": "shut()",
  "already-open": "shut()",
  combobox: "",
  "wrapper-entry": "shut()",
  "wrapper-return": "m.hidden=true;o.parentNode.focus()",
  "backdrop-fades": "shut();b.style.opacity=0;setTimeout(()=>b.hidden=true,D)",
  "native-dialog": "m.close()",
  "native-no-stop": "m.close()",
  "tab-slides-out": "shut()",
  // A clock elsewhere happens to tick while the panel closes in silence.
  "clock-ticks": "setTimeout(()=>{x.textContent='12:01'},D/2);setTimeout(shut,D)",
  reopens: "shut();setTimeout(reopen,D)",
  // The page cancels the second frame callback in a microtask of the first.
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

const escape = (...reasons: string[]): Open => ({ [LATE]: reasons });
const all = (reason: string): Open => Object.fromEntries([LATE, LOST, ESCAPED, OUTSIDE].map(c => [c, [reason]]));
// Nobody can settle a close near 350 ms.
const NEAR = { open: escape("too-close-to-call", "paint-undersampled") };
const BUSY = { open: escape("too-close-to-call"), slow: escape("paint-undersampled") };
// Firefox sometimes sends a picture whose time stamp is one frame ahead of the page, which looks like a panel that outlived its close.
const PICTURES = { slow: escape("paint-undersampled", "copies-differ", "panel-unclear") };
// The idle key paints these pages. Only a stream without gaps can show the silence after Escape all the same.
const IDLE = { slow: escape("paint-undersampled", "panel-unclear", "background-moves") };
const REPLACED = { open: escape("panel-unclear") };
const MOVES = { open: escape("background-moves") };

export const KNOWN: readonly Known[] = [
  ...Object.keys(FADES).flatMap(how =>
    [200, 320, 345, 356, 400].map(ms => ({
      how,
      ms,
      want: ms > 350 ? LATE : "",
      ...(how === "stall" ? BUSY : ms === 200 ? PICTURES : NEAR),
    })),
  ),
  { how: "silent", ms: 200, want: LATE, ...PICTURES },
  { how: "silent-frame", ms: 200, want: LATE, ...PICTURES },
  { how: "held-frames", ms: 200, want: LATE, ...PICTURES },
  { how: "late-observer", ms: 185, want: LATE, open: escape("too-close-to-call", "paint-undersampled") },
  { how: "value-late", ms: 200, want: "", ...PICTURES },
  { how: "last-child", ms: 200, want: "", ...PICTURES },
  { how: "corner", ms: 200, want: "", open: escape("copies-disagree"), ...PICTURES },
  { how: "spinner", ms: 200, want: LATE, ...MOVES },
  // Feedback that the recorder cannot tell from the spinner. Calling it silent would be a false error.
  { how: "spinner-fade", ms: 200, want: "", ...MOVES },
  { how: "random", ms: 200, want: LATE, ...PICTURES },
  { how: "counter-120", ms: 200, want: LATE, ...MOVES },
  { how: "counter-400", ms: 300, want: LATE, ...MOVES },
  { how: "worker", ms: 200, want: LATE, ...MOVES },
  { how: "any-key-flash", ms: 200, want: LATE, ...MOVES, ...PICTURES },
  { how: "clock-ticks", ms: 200, want: LATE, open: escape("changed-elsewhere"), ...PICTURES },
  { how: "never", ms: 0, want: LATE },
  { how: "lost", ms: 200, want: LOST, ...PICTURES },
  { how: "focus", ms: 450, want: "", open: { [LOST]: ["too-close-to-call"] } },
  { how: "focus", ms: 515, want: LOST, open: { [LOST]: ["too-close-to-call"] } },
  { how: "leak", ms: 0, want: ESCAPED },
  { how: "trap", ms: 0, want: "" },
  { how: "leaks-at-end", ms: 0, want: ESCAPED },
  { how: "editable-leak", ms: 0, want: ESCAPED },
  { how: "date-leak", ms: 0, want: ESCAPED },
  { how: "late-leak", ms: 90, want: ESCAPED },
  { how: "returns-focus", ms: 60, want: "" },
  { how: "tab-closes", ms: 0, want: "", open: { [ESCAPED]: ["not-walked-round"] } },
  { how: "tab-slides-out", ms: 0, want: "", open: { [ESCAPED]: ["not-walked-round"] } },
  { how: "late-entry", ms: 200, want: "" },
  { how: "entry-stolen", ms: 150, want: OUTSIDE, open: { [LOST]: ["copies-disagree"] } },
  { how: "stay", ms: 0, want: OUTSIDE },
  { how: "blur-on-tab", ms: 0, want: ESCAPED },
  { how: "native-dialog", ms: 0, want: "" },
  { how: "native-no-stop", ms: 0, want: "", open: { [ESCAPED]: ["not-walked-round"] } },
  { how: "combobox", ms: 0, want: "" },
  { how: "wrapper-entry", ms: 0, want: "", open: { [OUTSIDE]: ["focus-unclear"] } },
  { how: "wrapper-return", ms: 0, want: "", open: { [LOST]: ["focus-unclear"] } },
  { how: "backdrop-fades", ms: 250, want: "", ...REPLACED },
  { how: "banner-first", ms: 0, want: "" },
  { how: "two-panels", ms: 0, want: "", open: all("several-panels") },
  { how: "already-open", ms: 0, want: "", open: all("panel-not-opened") },
  { how: "burn", ms: 600, want: LATE, ...BUSY },
  { how: "burn-keyup", ms: 600, want: LATE, ...BUSY },
  { how: "burn-message", ms: 600, want: LATE, ...BUSY },
  { how: "burn-after", ms: 600, want: LATE, ...BUSY },
  { how: "network", ms: 200, want: "", ...PICTURES },
  { how: "busy-fade", ms: 260, want: "", ...BUSY },
  { how: "busy-fade", ms: 385, want: LATE, ...BUSY },
  { how: "cancel-frame", ms: 0, want: "" },
  { how: "cancel-timer", ms: 20, want: "" },
  { how: "swap-same-id", ms: 0, want: LATE },
  { how: "swap-new-id", ms: 0, want: LATE, ...REPLACED },
  { how: "swap-hidden", ms: 0, want: LATE, ...REPLACED },
  { how: "swap-roleless", ms: 0, want: LATE, ...REPLACED },
  { how: "swap-red", ms: 0, want: LATE, ...REPLACED },
  { how: "ghost", ms: 450, want: LATE, ...REPLACED },
  { how: "slides-out", ms: 0, want: "", ...REPLACED },
  { how: "slides-red", ms: 0, want: "", ...REPLACED },
  { how: "slides-then-hides", ms: 450, want: "", ...REPLACED },
  { how: "clip-path", ms: 0, want: "", ...REPLACED },
  { how: "clipped-away", ms: 0, want: "", ...REPLACED },
  { how: "opens-another", ms: 0, want: "", ...REPLACED },
  { how: "reopens", ms: 50, want: LATE },
  { how: "reopens", ms: 180, want: LATE },
  { how: "microtask-focus", ms: 345, want: "", ...NEAR },
  { how: "microtask-lost", ms: 345, want: LOST, ...NEAR },
  { how: "microtask-paint", ms: 200, want: LATE, ...PICTURES },
  { how: "swap-shadow", ms: 0, want: LATE, ...REPLACED },
  { how: "leaves-trigger", ms: 0, want: LOST },
  { how: "returns-then-leaves", ms: 50, want: LOST },
  { how: "f9-undone", ms: 200, want: LATE, ...IDLE },
  { how: "f9-paints", ms: 200, want: LATE, ...IDLE },
  { how: "others-paint", ms: 200, want: LATE, ...IDLE },
];

const NATIVE = "o.onclick=()=>{m.hidden=false;m.showModal()};";
const WRAP = (id: string) => `const w=document.createElement('div');w.tabIndex=-1;${id}.before(w);w.append(${id});`;
const COUNTER =
  "{let n=1;const p=document.createElement('p');p.style.cssText='position:absolute;top:300px;left:300px;font-size:40px';document.body.append(p);setInterval(()=>p.textContent=n*=7,+HOW.split('-')[1])}";

export const knownPage = (how: string, ms: string) => {
  const modal =
    /^(leak|trap|stay|leaks-at-end|late-entry|(editable|date|late)-leak|returns-focus|tab-closes|tab-slides-out|entry-stolen|blur-on-tab|native-dialog|native-no-stop|wrapper-entry)$/.test(
      how,
    );
  const no = "m.addEventListener('keydown',e=>{if(e.key==='Tab'&&e.shiftKey)e.preventDefault()});";
  const native = how.startsWith("native"),
    tag = native ? "dialog" : "div";
  const on = how === "burn-keyup" ? "onkeyup" : "onkeydown";
  const extra: Record<string, string> = {
    trap: "m.addEventListener('keydown',e=>{if(e.key==='Tab')e.preventDefault()})",
    "leaks-at-end": no + "for(let i=0;i<7;i++)m.append(m.firstChild.cloneNode(true))",
    // Stops that a list of button and input selectors does not contain, and one that takes several Tab presses.
    "editable-leak":
      no +
      "for(let i=0;i<7;i++){const d=document.createElement('div');d.contentEditable=true;d.textContent='abc';m.append(d)}",
    "date-leak": no + "const d=document.createElement('input');d.type='date';m.append(d)",
    "late-leak": "m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();setTimeout(()=>x.focus(),D)}})",
    // Focus leaves on Tab and the page brings it back a little later.
    "returns-focus":
      "document.addEventListener('focusin',e=>{if(!m.hidden&&!m.contains(e.target))setTimeout(()=>m.firstChild.focus(),D)})",
    "tab-slides-out":
      "m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();m.style.transform='translateX(-400px)';x.focus()}})",
    "tab-closes": "m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();m.hidden=true;x.focus()}})",
    "entry-stolen": "o.addEventListener('click',()=>setTimeout(()=>x.focus(),D))",
    "blur-on-tab": "m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();e.target.blur()}})",
    // Tab goes round through the browser's own controls. The second dialog has nothing else to stop at.
    "native-dialog": NATIVE + "m.append(m.firstChild.cloneNode(true),m.firstChild.cloneNode(true))",
    "native-no-stop": NATIVE + "m.textContent='Saved';m.tabIndex=-1;m.autofocus=true",
    // Focus is in the text field before, while and after the list is open.
    combobox:
      "const i=document.createElement('input');o.before(i);o.onmousedown=e=>e.preventDefault();o.onclick=()=>{m.hidden=false;i.focus()};document.onkeydown=e=>{if(e.key==='Escape')m.hidden=true}",
    // Focus goes to an element around the dialog, or around the trigger.
    "wrapper-entry":
      WRAP("m") +
      "w.onkeydown=e=>{if(e.key==='Tab')e.preventDefault();if(e.key==='Escape')shut()};m.onkeydown=null;o.onclick=()=>{m.hidden=false;w.focus()}",
    "wrapper-return": WRAP("o"),
    "backdrop-fades":
      "const b=document.createElement('div');b.hidden=true;b.style.cssText='position:fixed;inset:0;background:#0008;transition:opacity '+D+'ms';m.before(b);o.addEventListener('click',()=>b.hidden=false)",
    // A panel that has nothing to do with the trigger, and two that open together. The trigger does not name its own.
    "banner-first":
      "o.removeAttribute('aria-controls');const b=m.cloneNode(true);b.id='';b.hidden=false;b.role='dialog';b.style.cssText='position:absolute;top:300px;left:300px;width:200px;height:90px';document.body.prepend(b)",
    "two-panels":
      "o.removeAttribute('aria-controls');const b=m.cloneNode(true);b.id='n';m.before(b);b.style.left='300px';o.addEventListener('click',()=>b.hidden=false)",
    "already-open": "m.hidden=false",
    "any-key-flash":
      "document.addEventListener('keydown',()=>{document.body.style.background='red';setTimeout(()=>document.body.style.background='',75)},true)",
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
body:last-child #m.closing{background:red}@keyframes spin{to{rotate:360deg}}.spin{position:absolute;top:300px;left:300px;width:40px;height:40px;background:linear-gradient(90deg,#000,#fff);animation:spin 1s linear infinite}</style>
<button id="o" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="m">Open</button>${how === "clipped-away" ? '<div style="position:absolute;top:50px;left:0;width:400px;height:150px;overflow:hidden">' : ""}<${tag} id="m" ${native ? "" : modal ? 'role="dialog" aria-modal="true"' : 'role="menu"'} hidden>${how === "value-late" ? '<input value="Search">' : `<button${modal ? "" : ' role="menuitem"'}>One</button>`}</${tag}>${how === "clipped-away" ? "</div>" : ""}<button id="x">After</button>${how.startsWith("spinner") ? '<div class="spin"></div>' : how === "worker" ? '<div class="box" style="position:absolute;top:300px;left:0px;width:40px;height:40px;background:#000"></div>' : ""}
<script>const D=${ms},HOW='${how}',o=document.getElementById('o'),m=document.getElementById('m'),x=document.getElementById('x'),shut=()=>{m.hidden=true;o.focus()},reopen=()=>{m.hidden=false;m.firstChild.focus()},real=()=>new Event('x').timeStamp,burn=()=>{const t=real();while(real()-t<D);};
o.onclick=()=>{m.hidden=false;${["stay", "leaves-trigger", "late-entry"].includes(how) ? "" : "m.firstChild.focus()"}};
${["stay", "leaves-trigger"].includes(how) ? "o" : how === "entry-stolen" ? "document" : "m"}.${on}=e=>{if(e.key==='Escape'){${FADES[how] ?? OTHERS[how]}}};${extra[how] ?? ""}</script></html>`;
};

/**
 * Pages of the fourth review on which the prototype still gives a wrong answer. None is repaired. `misread` records them again and
 * fails when no engine gives the wrong answer listed here any longer. `says` is empty when the rule is not asked at all.
 */
export const MISREAD: readonly {
  readonly name: string;
  readonly how: string;
  readonly ms: number;
  readonly add: string;
  readonly code: string;
  readonly truth: "held" | "violated" | "not asked" | "unknown";
  readonly says: "held" | "violated" | "";
}[] = [
  // The click opens nothing, so there is no evidence about a panel that it opened.
  ["opens-on-focus", "stay", 0, "o.onfocus=()=>m.hidden=false;o.onclick=null", OUTSIDE, "unknown", "violated"],
  // The panel is there from the start and only gets its role from the click.
  [
    "role-on-click",
    "stay",
    0,
    "m.hidden=false;m.removeAttribute('role');o.removeAttribute('aria-controls');o.onclick=()=>m.setAttribute('role','dialog')",
    OUTSIDE,
    "unknown",
    "violated",
  ],
  // Focus stays inside for 565 ms after Tab, which is longer than the rule looks, and only then leaves.
  [
    "leaves-after-565",
    "trap",
    0,
    "m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();setTimeout(()=>x.focus(),565)}})",
    ESCAPED,
    "unknown",
    "violated",
  ],
  // Focus is outside for 565 ms after every Tab.
  [
    "back-after-565",
    "trap",
    0,
    "m.addEventListener('keydown',e=>{if(e.key==='Tab'){x.focus();setTimeout(()=>m.firstChild.focus(),565)}})",
    ESCAPED,
    "violated",
    "held",
  ],
  // Tab goes from the first button to the second and then out of the dialog, 90 ms late each time.
  [
    "late-steps",
    "trap",
    0,
    "m.append(m.firstChild.cloneNode(true));m.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();const to=e.target===m.firstChild?m.lastChild:x;setTimeout(()=>to.focus(),90)}})",
    ESCAPED,
    "violated",
    "held",
  ],
  // The page's own capture listener runs before the recorder's and moves focus first.
  [
    "combobox-detour",
    "combobox",
    0,
    "window.addEventListener('keydown',e=>{if(e.key==='Escape'){const i=document.activeElement;o.focus();setTimeout(()=>i.focus(),30)}},true)",
    LOST,
    "not asked",
    "violated",
  ],
  [
    "closes-in-capture",
    "never",
    0,
    "window.addEventListener('keydown',e=>{if(e.key==='Escape'){m.hidden=true;x.focus()}},true)",
    LOST,
    "violated",
    "",
  ],
  // The copy keeps its button, but most of the panel was background.
  [
    "swap-transparent",
    "swap-roleless",
    0,
    "m.style.cssText='width:400px;height:300px;background:blue';const r=m.replaceWith;m.replaceWith=c=>{c.style.background='transparent';c.style.border='0';r.call(m,c)}",
    LATE,
    "violated",
    "held",
  ],
  // The clock that ticks lies over the panel and does not belong to it.
  [
    "clock-over-panel",
    "clock-ticks",
    200,
    "x.style.cssText='position:absolute;top:72px;left:130px;z-index:4'",
    LATE,
    "violated",
    "held",
  ],
  // Only the recorder's own style sheet makes this page respond.
  [
    "sees-the-stamp",
    "silent",
    200,
    "m.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.adoptedStyleSheets.length)m.style.background='red'})",
    LATE,
    "violated",
    "held",
  ],
].map(([name, how, ms, add, code, truth, says]) => ({ name, how, ms, add, code, truth, says }) as never);

/** The lower 60 px are painted by a pseudo-element with its own color, which the measure does not follow. It reports 0. */
export const MISREAD_CLIP = {
  lost: 60,
  says: 0,
  html: "<!doctype html><title>t</title><style>#m{position:relative;width:100px;height:100px;background:black}#m::after{content:'';position:absolute;left:0;top:40px;width:100px;height:60px;background:red}</style><div style='overflow:clip;height:40px'><div id=m></div></div>",
};

/** Panels under a clip, with the thickness in CSS pixels that the page really loses. `null` means it cannot be measured. */
export const CLIPS: readonly { name: string; lost: number | null; html: string }[] = [
  ["opaque", 60, "", ""],
  ["panel at 40% opacity", 60, "", "opacity:.4"],
  ["ancestor at 40% opacity", 60, "opacity:.4", ""],
  ["ancestor at 2% opacity", null, "opacity:.02", ""],
  ["lost part at 20% opacity", null, "", "mask-image:linear-gradient(#000 35px,rgb(0 0 0/.2) 35px)"],
  ["lost part at 5% opacity", null, "", "mask-image:linear-gradient(#000 40px,rgb(0 0 0/.05) 40px)"],
  ["lost part at 1% opacity", null, "", "mask-image:linear-gradient(#000 40px,rgb(0 0 0/.01) 40px)"],
  ["3 px lost at 5% opacity", null, "height:97px", "mask-image:linear-gradient(#000 40px,rgb(0 0 0/.05) 40px)"],
  ["not clipped", 0, "height:200px", ""],
  ["below the viewport", null, "margin-top:2000px", ""],
].map(([name, lost, outer, panel]) => ({
  name: name as string,
  lost: lost as number | null,
  html: `<!doctype html><title>t</title><div style="overflow:clip;height:40px;${outer}"><div id=m style="width:100px;height:100px;background:black;${panel}"></div></div>`,
}));
