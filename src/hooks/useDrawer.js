// A drawer's life on screen (features/settings SettingsDrawer): it stays shown while it slides out
// (settings-drawer.css .is-closing), then hides; while open, Escape closes it (once no menu is open over it), and focus
// moves to its close button and back to where it was afterwards. Whether it is still on screen is kept by the caller
// (shown, setShown: state/settingsDrawer), so what the drawer covers can follow the slide-out too: on a narrow window
// the bar with Setup stays hidden until the drawer has gone, and focus goes back to Setup then.
// Returns { shown, closing, closeRef }.
import { useEffect, useEffectEvent, useRef } from 'react';

const CLOSE_MS = 180; // the slide-out (settings-drawer.css drawer-leave)

export function useDrawer(open, close, shown, setShown) {
  const closeRef = useRef(null), back = useRef(null), onClose = useEffectEvent(() => close());
  const show = useEffectEvent((v) => setShown(v));
  // where focus was before the drawer opened, once it can take focus again (null: nowhere to go back to)
  const returnFocus = useEffectEvent(() => {
    const el = back.current;
    if (!el?.isConnected) { back.current = null; return; }
    el.focus();
    if (document.activeElement === el) back.current = null;
  });
  const onScreen = open || shown; // opening shows it at once; closing hides it after the slide-out
  useEffect(() => {
    if (open) { show(true); return undefined; }
    const t = setTimeout(() => show(false), CLOSE_MS);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    back.current = document.activeElement;
    closeRef.current?.focus();
    const escape = (e) => { if (e.key === 'Escape' && !document.querySelector(':popover-open')) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('keydown', escape); returnFocus(); };
  }, [open]);
  // (what it went back from may have been hidden while the drawer was on screen: try again once it has gone)
  useEffect(() => { if (!onScreen) returnFocus(); }, [onScreen]);
  return { shown: onScreen, closing: onScreen && !open, closeRef };
}
