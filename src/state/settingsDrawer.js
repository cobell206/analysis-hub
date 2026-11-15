// The Settings drawer at the right edge: open or not, and which tab it shows. UI only: the settings themselves live
// in the page's store (state/thermal).
import { create } from 'zustand';

export const useSettingsDrawer = create((set) => ({
  open: false,
  section: 'sink',
  setSection: (section) => set({ section }),
  setOpen: (open) => set({ open }),
}));
