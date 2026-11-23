// The 3D views' orbit controls (lib/view3d/controls.js) against a stand-in canvas: a plain wheel is left to the page,
// a ctrl-wheel (and a pinch, which arrives as one) zooms, and dispose leaves no wheel listener behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera } from 'three';
import { ViewOrbitControls } from '../src/lib/view3d/controls.js';

class Canvas extends EventTarget {
  style = {};
  ownerDocument = new EventTarget();
  // the listeners on it, as the DOM keeps them: one per type, function and capture
  added = [];
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 300 }; }
  addEventListener(type, fn, options) {
    const capture = options === true || Boolean(options?.capture);
    if (!this.added.some((l) => l.type === type && l.fn === fn && l.capture === capture)) this.added.push({ type, fn, capture });
    super.addEventListener(type, fn, options);
  }
  removeEventListener(type, fn, options) {
    const capture = options === true || Boolean(options?.capture);
    this.added = this.added.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
    super.removeEventListener(type, fn, options);
  }
  wheels() { return this.added.filter((l) => l.type === 'wheel').map((l) => (l.capture ? 'capture' : 'bubble')).sort(); }
}

const wheel = (mods = {}) => Object.assign(new Event('wheel', { cancelable: true }), { deltaY: 100, deltaMode: 0, clientX: 200, clientY: 150, ctrlKey: false, metaKey: false, ...mods });

test('a plain wheel scrolls the page; a ctrl- or cmd-wheel zooms the view', () => {
  const canvas = new Canvas(), camera = new PerspectiveCamera(40, 4 / 3), controls = new ViewOrbitControls(camera, canvas);
  camera.position.set(0, 0, 100);
  let zooms = 0;
  controls.addEventListener('start', () => { zooms++; });
  const plain = wheel();
  canvas.dispatchEvent(plain);
  assert.equal(zooms, 0);
  assert.equal(plain.defaultPrevented, false);
  for (const mods of [{ ctrlKey: true }, { metaKey: true }]) {
    const zoom = wheel(mods);
    canvas.dispatchEvent(zoom);
    assert.equal(zoom.defaultPrevented, true);
  }
  assert.equal(zooms, 2);
  controls.dispose();
});

test('dispose takes the page-scroll listener off the canvas with the controls\' own', () => {
  const canvas = new Canvas(), controls = new ViewOrbitControls(new PerspectiveCamera(), canvas);
  assert.deepEqual(canvas.wheels(), ['bubble', 'capture']);
  controls.dispose();
  assert.deepEqual(canvas.wheels(), []);
});
