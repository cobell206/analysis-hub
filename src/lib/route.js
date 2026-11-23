// Which page the address names: /projects is what the user keeps, /cfd the duct solver, /beam the beam calculator, /joints the fasteners,
// anything else the heat sink.
// Each page has an icon (components/ui/Icon) for its link in the navbar.
// Page links are real links (they open in a new tab, the back button works); a plain click swaps the page without a
// reload. The page store is notified for both kinds of navigation.

export const PAGES = [
  { value: 'projects', path: '/projects', label: 'Projects', icon: 'folder' },
  { value: 'thermal', path: '/', label: 'Heat sink', icon: 'heatsink' },
  { value: 'cfd', path: '/cfd', label: 'CFD', icon: 'flow' },
  { value: 'beam', path: '/beam', label: 'Beam', icon: 'beam' },
  { value: 'joint', path: '/joints', label: 'Fasteners', icon: 'bolt' },
];

const pageOf = (path) => PAGES.find((p) => p.path !== '/' && path.replace(/\/+$/, '') === p.path)?.value || 'thermal';
export const currentPage = () => pageOf(globalThis.window?.location.pathname ?? '/');

// One listener (the page store, state/settingsDrawer.js): it is told of a page link and of Back and Forward alike.
let pageChanged, listening;
const notifyPageChange = () => pageChanged?.(currentPage());
export function onPageChange(listener) {
  pageChanged = listener;
  if (listening === window) return;
  listening = window;
  window.addEventListener('popstate', notifyPageChange);
}

// to a page, without a reload
export function navigate(path) {
  if (window.location.pathname !== path) { window.history.pushState(null, '', path); window.scrollTo(0, 0); }
  notifyPageChange();
}

// to a page in place of the address on screen, adding no history entry (the return from sign-in)
export function replace(path) {
  window.history.replaceState(null, '', path);
  notifyPageChange();
}

// onClick for a page link: stay in the app unless the click asks for a new tab or window
export function go(e, path) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(path);
}
