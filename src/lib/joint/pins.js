// Pins: the standard diameters of solid pins and the slotted spring pins with the load each is made to carry.

// Solid pins, mm: dowel pins (ISO 2338, ISO 8734) and clevis pins (ISO 2340) between them.
export const PIN_SIZES = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 25, 27, 30, 36, 40, 50];

// Slotted spring pins, heavy duty (ISO 8752): [diameter mm, wall mm, the least double shear load they break at, kN].
export const SPRING_PINS = [
  [1.5, 0.3, 1.58], [2, 0.4, 2.82], [2.5, 0.5, 4.38], [3, 0.6, 6.32], [3.5, 0.75, 9.06], [4, 0.8, 11.24], [4.5, 1, 15.36],
  [5, 1, 17.54], [6, 1.25, 26.04], [8, 1.5, 42.76], [10, 2, 70.16], [12, 2.5, 104.1], [13, 2.5, 115.1], [14, 3, 144.7],
  [16, 3, 171], [18, 3.5, 222.5], [20, 4, 280.6],
].map(([d, wall, doubleShear]) => ({ d, wall, doubleShear: doubleShear * 1000 }));

// the spring pin of a diameter (mm), or null
export const springPin = (d) => SPRING_PINS.find((p) => Math.abs(p.d - d) < 1e-6) || null;
