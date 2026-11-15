import { useLayoutEffect, useState } from 'react';

// Content-box width of an element, updated on resize.
export function useElementWidth(ref) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

// Content-box width and height of an element, updated on resize.
export function useElementSize(ref) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const set = (width, height) => setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    set(el.clientWidth, el.clientHeight);
    const ro = new ResizeObserver(([entry]) => set(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

// Whether the workspace (the window less an open Settings drawer) is at least min wide: the layout's wide tier
// (styles/layout.css, a 27" or 32" screen), for a page that arranges its parts differently there, not just re-spans.
export function useWide(min = 1800) {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = document.querySelector('.workspace');
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= min));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return wide;
}
