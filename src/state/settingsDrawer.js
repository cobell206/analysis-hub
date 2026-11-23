// The current page and the Settings drawer's open state share an update so the page has its final width on entry.
// The selected tab lives here too, while the settings themselves live in each calculator's store.
import { create } from 'zustand';
import { currentPage, onPageChange } from '../lib/route.js';

// The pages with a Setup drawer; Projects and the account have none.
export const CALCULATORS = new Set(['thermal', 'cfd', 'beam', 'joint']);

export const useSettingsDrawer = create((set) => {
  const visited = new Set();
  function opensOnEntry(page) {
    if (page === 'thermal' || !CALCULATORS.has(page) || visited.has(page)) return false;
    // A first visit at a narrow width also uses up the page's automatic opening.
    visited.add(page);
    return window.matchMedia('(min-width: 1100px)').matches;
  }

  if (typeof window !== 'undefined') onPageChange((page) => {
    set((state) => page === state.page ? state : { page, open: opensOnEntry(page) || state.open });
  });

  const page = currentPage();
  return {
    page,
    open: opensOnEntry(page),
    section: 'sink',
    setSection: (section) => set({ section }),
    setOpen: (open) => set({ open }),
  };
});
