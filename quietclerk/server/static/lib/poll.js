// "Ask again every few seconds while this is on screen": one place for the intervals (tests shorten them) and for the rule that a
// poll ends when the node it serves has left the page or sits in a hidden panel. A person who left the screen is not asked about.
export const timing = {
  pollMs: 3000,     // the sign-in state while a login is open, the phone pairing and folder
  pollLimit: 200,   // reads a login poll gets before it gives up (10 minutes)
  modelMs: 2000,    // the model download progress
};

// Whether a node is on the screen the person is looking at: still in the page and not inside a hidden panel.
export function isShown(el) {
  if (!el || !el.isConnected) return false;
  for (let node = el; node && node.nodeType === 1; node = node.parentNode) if (node.hidden) return false;
  return true;
}

// Calls fn now and then until `stop()` or until `el` is no longer shown. One request at a time: the next wait starts after fn is done.
export function every(el, fn, ms = () => timing.pollMs) {
  let timer = null, stopped = false;
  const tick = async () => {
    timer = null;
    if (stopped || !isShown(el)) return;
    await fn();
    if (!stopped) timer = setTimeout(tick, ms());
  };
  timer = setTimeout(tick, ms());
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
