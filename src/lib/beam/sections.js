// Standard rolled I-sections: the European series IPE (narrow flange), HEA and HEB (wide flange) of EN 10365
// (formerly Euronorm 19-57 and 53-62), by their nominal sizes in mm: [name, h, b, tw, tf, r]. The section properties
// are computed from these, root fillets included (engine/beam/section), which is how the standard's own tables are
// made: the tests hold a spread of them to the published area, second moment and plastic modulus.
const SERIES = {
  IPE: [
    [80, 80, 46, 3.8, 5.2, 5], [100, 100, 55, 4.1, 5.7, 7], [120, 120, 64, 4.4, 6.3, 7], [140, 140, 73, 4.7, 6.9, 7],
    [160, 160, 82, 5, 7.4, 9], [180, 180, 91, 5.3, 8, 9], [200, 200, 100, 5.6, 8.5, 12], [220, 220, 110, 5.9, 9.2, 12],
    [240, 240, 120, 6.2, 9.8, 15], [270, 270, 135, 6.6, 10.2, 15], [300, 300, 150, 7.1, 10.7, 15], [330, 330, 160, 7.5, 11.5, 18],
    [360, 360, 170, 8, 12.7, 18], [400, 400, 180, 8.6, 13.5, 21], [450, 450, 190, 9.4, 14.6, 21], [500, 500, 200, 10.2, 16, 21],
    [550, 550, 210, 11.1, 17.2, 24], [600, 600, 220, 12, 19, 24],
  ],
  HEA: [
    [100, 96, 100, 5, 8, 12], [120, 114, 120, 5, 8, 12], [140, 133, 140, 5.5, 8.5, 12], [160, 152, 160, 6, 9, 15],
    [180, 171, 180, 6, 9.5, 15], [200, 190, 200, 6.5, 10, 18], [220, 210, 220, 7, 11, 18], [240, 230, 240, 7.5, 12, 21],
    [260, 250, 260, 7.5, 12.5, 24], [280, 270, 280, 8, 13, 24], [300, 290, 300, 8.5, 14, 27], [320, 310, 300, 9, 15.5, 27],
    [340, 330, 300, 9.5, 16.5, 27], [360, 350, 300, 10, 17.5, 27], [400, 390, 300, 11, 19, 27], [450, 440, 300, 11.5, 21, 27],
    [500, 490, 300, 12, 23, 27], [550, 540, 300, 12.5, 24, 27], [600, 590, 300, 13, 25, 27],
  ],
  HEB: [
    [100, 100, 100, 6, 10, 12], [120, 120, 120, 6.5, 11, 12], [140, 140, 140, 7, 12, 12], [160, 160, 160, 8, 13, 15],
    [180, 180, 180, 8.5, 14, 15], [200, 200, 200, 9, 15, 18], [220, 220, 220, 9.5, 16, 18], [240, 240, 240, 10, 17, 21],
    [260, 260, 260, 10, 17.5, 24], [280, 280, 280, 10.5, 18, 24], [300, 300, 300, 11, 19, 27], [320, 320, 300, 11.5, 20.5, 27],
    [340, 340, 300, 12, 21.5, 27], [360, 360, 300, 12.5, 22.5, 27], [400, 400, 300, 13.5, 24, 27], [450, 450, 300, 14, 26, 27],
    [500, 500, 300, 14.5, 28, 27], [550, 550, 300, 15, 29, 27], [600, 600, 300, 15.5, 30, 27],
  ],
};

// [{ name: 'IPE 200', series, shape, h, b, tw, tf, r }], series by series, smallest first
export const STANDARD_SECTIONS = Object.entries(SERIES).flatMap(([series, rows]) => rows.map(([n, h, b, tw, tf, r]) => ({ name: `${series} ${n}`, series, shape: 'ibeam', h, b, tw, tf, r })));
const SIZES = ['h', 'b', 'tw', 'tf', 'r'];

// A standard section's sizes by its name ("IPE 200", "ipe200", "HE 200 A"), or null.
export function standardSection(name) {
  const key = String(name || '').toUpperCase().replace(/\s+/g, '').replace(/^HE(\d+)([AB])$/, 'HE$2$1');
  return STANDARD_SECTIONS.find((s) => s.name.replace(' ', '') === key) || null;
}

// The name of the standard section a design's section is, or null: an I-beam whose every size is the catalog's.
export function standardName(section) {
  if (section?.shape !== 'ibeam') return null;
  return STANDARD_SECTIONS.find((s) => SIZES.every((k) => Math.abs((section[k] || 0) - s[k]) < 1e-6))?.name || null;
}
