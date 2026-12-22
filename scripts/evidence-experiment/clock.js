// SPDX-License-Identifier: MIT
// Test-only page script: timers, frames, Date, performance.now and animations advance only when the driver says so.
(() => {
  // Each document would get its own clock, and nobody would advance the ones in child frames.
  if (window !== window.top) return;
  const real = {
    setTimeout: window.setTimeout.bind(window),
    raf: window.requestAnimationFrame.bind(window),
    now: performance.now.bind(performance),
  };
  const FRAME = 1000 / 60,
    epoch = Date.now();
  let ended = false,
    now = 0,
    seq = 1,
    nextFrame = FRAME;
  const timers = new Map(),
    frames = new Map(),
    running = new Map(),
    adopted = new Set();
  // Reads are free, so asking for the time never shifts an animation. After 1000 reads with no event between them it is a busy-wait, and each read costs 50 us so that it ends.
  let reads = 0;
  const read = () => (++reads > 1000 ? (now += 0.05) : now);
  const add = (fn, ms, repeat, args) => {
    const id = seq++;
    timers.set(id, { id, at: now + Math.max(0, Number(ms) || 0), fn, repeat, args });
    return id;
  };
  window.setTimeout = (fn, ms, ...a) => add(fn, ms, 0, a);
  window.setInterval = (fn, ms, ...a) => add(fn, ms, Math.max(1, Number(ms) || 0), a);
  window.clearTimeout = window.clearInterval = id => {
    timers.delete(id);
  };
  window.requestAnimationFrame = fn => {
    const id = seq++;
    frames.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = id => {
    frames.delete(id);
    running.delete(id);
  };
  window.requestIdleCallback = fn => add(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1, 0, []);
  window.cancelIdleCallback = window.clearTimeout;
  const D = Date;
  window.Date = new Proxy(D, {
    construct: (t, a, n) => Reflect.construct(t, a.length ? a : [epoch + read()], n),
    apply: () => new D(epoch + read()).toString(),
    get: (t, k) => (k === "now" ? () => Math.floor(epoch + read()) : Reflect.get(t, k)),
  });
  performance.now = read;
  // Script-made animations are taken over at birth, so a currentTime set by the app survives.
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...a) {
    const x = animate.apply(this, a);
    if (x.playState === "running" || x.pending) {
      adopted.add(x);
      x.pause();
      x.currentTime = 0;
    }
    return x;
  };
  // Work that never asks for the time is invisible to this clock. A real-time heartbeat notices it, whatever event started it.
  let blocked = 0,
    beat = real.now();
  const gap = () => {
    const ms = real.now() - beat;
    return ms >= 50 ? ms : 0;
  };
  const pulse = () => {
    blocked += gap();
    beat = real.now();
    real.setTimeout(pulse, 4);
  };
  pulse();
  const call = (fn, args) => {
    const since = now,
      playing = [...adopted];
    try {
      typeof fn === "function" ? fn(...args) : (0, eval)(String(fn));
    } catch (e) {
      real.setTimeout(() => {
        throw e;
      });
    }
    // A busy-wait moves the clock, and animations that were already playing move with it. New ones start on the next frame.
    if (now > since) advance(now - since, playing);
  };
  const turn = () => new Promise(r => real.setTimeout(r, 0));
  const flush = async () => {
    await turn();
    if (ended) {
      ended = false;
      await new Promise(r => real.raf(() => real.raf(r)));
      await turn();
    }
  };
  const adopt = () => {
    for (const a of document.getAnimations()) {
      if (!adopted.has(a) && (a.playState === "running" || a.pending)) {
        adopted.add(a);
        try {
          a.pause();
          a.currentTime = 0;
        } catch {}
      }
    }
  };
  // Input starts a CSS transition in real time. Take it over on the next real frame, not at the next step.
  const watch = () => {
    adopt();
    real.raf(watch);
  };
  real.raf(watch);
  const advance = (dt, playing = adopted) => {
    for (const a of playing) {
      if (a.playState === "idle" || a.playState === "finished") {
        adopted.delete(a);
        continue;
      }
      const end = Number(a.effect?.getComputedTiming().endTime ?? 0),
        to = Number(a.currentTime ?? 0) + dt * (a.playbackRate || 0);
      try {
        if (to >= end - 0.01 && Number.isFinite(end)) {
          a.finish();
          ended = true;
        } else a.currentTime = to;
      } catch {}
    }
  };
  window.__clock = {
    get now() {
      return now;
    },
    get blocked() {
      return blocked + gap();
    },
    onevent: null,
    step(ms) {
      return this.stepTo(now + ms);
    },
    async stepTo(until) {
      adopt();
      for (let guard = 0; guard < 20000; guard++) {
        let due = null;
        reads = 0;
        for (const t of timers.values())
          if (t.at <= until && (!due || t.at < due.at || (t.at === due.at && t.id < due.id))) due = t;
        const frameDue = nextFrame <= until;
        // An animation that ends between two frames is an event of its own, so its time is exact.
        let ends = Infinity;
        for (const a of adopted)
          if (a.playbackRate > 0)
            ends = Math.min(
              ends,
              now + (Number(a.effect?.getComputedTiming().endTime ?? 0) - Number(a.currentTime ?? 0)) / a.playbackRate,
            );
        if (ends <= until && ends > now && ends < (due?.at ?? Infinity) && ends < nextFrame) {
          advance(ends - now);
          now = ends;
          await flush();
          adopt();
          this.onevent?.(now);
          continue;
        }
        if (!due && !frameDue) break;
        if (due && (!frameDue || due.at <= nextFrame)) {
          if (due.at > now) {
            advance(due.at - now);
            now = due.at;
          }
          if (due.repeat) due.at = now + due.repeat;
          else timers.delete(due.id);
          call(due.fn, due.args);
        } else {
          if (nextFrame > now) {
            advance(nextFrame - now);
            now = nextFrame;
          }
          nextFrame += FRAME;
          for (const [id, fn] of frames) running.set(id, fn);
          frames.clear();
          // A callback can cancel a later one of the same frame.
          for (const [id, fn] of running) {
            running.delete(id);
            call(fn, [now]);
            // The browser runs microtasks between two callbacks, and they can cancel the next one.
            if (running.size) await turn();
          }
        }
        await flush();
        adopt();
        this.onevent?.(now);
      }
      if (until > now) {
        advance(until - now);
        now = until;
      }
      await flush();
      return now;
    },
  };
})();
