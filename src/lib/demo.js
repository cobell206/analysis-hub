// Vite supplies the build mode and the app's root. Node tests run without either.
export const DEMO = import.meta.env?.MODE === 'demo';
export const BASE = import.meta.env?.BASE_URL ?? '/';
