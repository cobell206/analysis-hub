// Expose the binary readers, default ranges, and the layers the CFD and stress viewports draw.
export { fieldRanges } from '../colormap.js';
export { parseSurface, parseVolume, parseStreamlines } from './parse.js';
export { surfaceLayer } from './surface.js';
export { sectionLayer } from './section.js';
export { streamLayer } from './stream.js';
export { hotspotLayer } from './hotspot.js';
export { partLayer } from './part.js';
export { arrowsLayer } from './arrows.js';
