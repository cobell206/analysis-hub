// Orbit controls whose wheel works as in the app's other 3D views: the page scrolls under the pointer, and the view
// zooms on ctrl- or cmd-scroll and on a trackpad pinch (which arrives as ctrl-wheel). The CFD viewport and the
// fasteners view share them.
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const pageScroll = (event) => { if (!event.ctrlKey && !event.metaKey) event.stopImmediatePropagation(); };

export class ViewOrbitControls extends OrbitControls {
  constructor(camera, canvas) {
    // a capture listener on the canvas runs before the controls' own, so it can keep a plain wheel from them
    canvas.addEventListener('wheel', pageScroll, { capture: true });
    super(camera, canvas);
  }

  dispose() {
    this.domElement?.removeEventListener('wheel', pageScroll, { capture: true });
    super.dispose();
  }
}
