// The current page and the Setup drawer's open state share an update so the page has its final width on entry.
// The selected tab lives here too, while the settings themselves live in each calculator's store; whether the drawer
// is on screen (open, or still sliding out: hooks/useDrawer keeps it); whether the window is wide (1100 px and up: the
// page makes room for the drawer, and the bar at the window's top right stays beside it); and the two places the
// design card can be shown (components/layout TitleRow): that bar (Pages), and, where the drawer covers the bar, the
// drawer's first card.
import { create } from 'zustand';
import { currentPage, onPageChange } from '../lib/route.js';

// The pages with a Setup drawer; Projects and the account have none.
export const CALCULATORS = new Set(['thermal', 'cfd', 'fea', 'beam', 'joint']);

// A wide window. The stylesheets lay out the open drawer at the same width, in window media queries that must match
// it: the bar beside the drawer (styles/layout.css, .page-bar--beside), the page's room for the drawer and the dock
// (styles/pages/settings-drawer.css, .workspace--open) and an agent's cards (styles/pages/agent.css).
const WIDE = '(min-width: 1100px)';

// Where the design card goes: into the drawer while the drawer is on screen (open, or still sliding out) and covers
// the bar, which it does on a window that is not wide; else into the bar. null: the place is not mounted yet.
export function cardSlotFor({ open, shown, wide, cardSlot, barSlot }) {
  return (open || shown) && !wide && cardSlot ? cardSlot : barSlot;
}

export const useSettingsDrawer = create((set) => {
  const visited = new Set();
  function opensOnEntry(page) {
    if (page === 'thermal' || !CALCULATORS.has(page) || visited.has(page)) return false;
    // A first visit at a narrow width also uses up the page's automatic opening.
    visited.add(page);
    return window.matchMedia(WIDE).matches;
  }

  const wide = typeof window === 'undefined' ? null : window.matchMedia(WIDE);
  wide?.addEventListener?.('change', (e) => set({ wide: e.matches }));
  if (typeof window !== 'undefined') onPageChange((page) => {
    set((state) => page === state.page ? state : { page, open: opensOnEntry(page) || state.open });
  });

  const page = currentPage(), open = opensOnEntry(page);
  return {
    page,
    open,
    shown: open,
    wide: wide?.matches ?? true,
    section: 'sink',
    setSection: (section) => set({ section }),
    setOpen: (open) => set({ open }),
    setShown: (shown) => set({ shown }),
    cardSlot: null,
    barSlot: null,
  };
});

// (ref callbacks, so stable: React calls them only when the element comes and goes)
export const setCardSlot = (el) => useSettingsDrawer.setState({ cardSlot: el });
export const setBarSlot = (el) => useSettingsDrawer.setState({ barSlot: el });
