// Which page the address names: /projects is what the user keeps, /cfd the duct solver, /beam the beam calculator, /joints the fasteners,
// anything else the heat sink.
// Page links are real links (they open in a new tab, the back button works); a plain click swaps the page without a
// reload.
import { useSyncExternalStore } from 'react';

export const PAGES = [
  { value: 'projects', path: '/projects', label: 'Projects' },
  { value: 'thermal', path: '/', label: 'Heat sink' },
  { value: 'cfd', path: '/cfd', label: 'CFD' },
  { value: 'beam', path: '/beam', label: 'Beam' },
  { value: 'joint', path: '/joints', label: 'Fasteners' },
];

const pageOf = (path) => PAGES.find((p) => p.path !== '/' && path.replace(/\/+$/, '') === p.path)?.value || 'thermal';
const listeners = new Set();
const subscribe = (l) => { listeners.add(l); window.addEventListener('popstate', l); return () => { listeners.delete(l); window.removeEventListener('popstate', l); }; };

export const usePage = () => useSyncExternalStore(subscribe, () => pageOf(window.location.pathname));

// to a page, without a reload
export function navigate(path) {
  if (window.location.pathname !== path) { window.history.pushState(null, '', path); window.scrollTo(0, 0); }
  listeners.forEach((l) => l());
}

// onClick for a page link: stay in the app unless the click asks for a new tab or window
export function go(e, path) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(path);
}
