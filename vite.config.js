// The server serves index.html for every page. GitHub Pages needs a file at each demo address.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const demoPages = {
  name: 'demo-pages',
  enforce: 'post',
  generateBundle(_, bundle) {
    // (the Stress page's sample part, which the demo has no page for)
    for (const name of Object.keys(bundle)) if (name.endsWith('.step')) delete bundle[name];
    for (const page of ['beam', 'joints']) {
      this.emitFile({ type: 'asset', fileName: `${page}/index.html`, source: bundle['index.html'].source });
    }
  },
};

export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    base: demo ? '/analysis-hub/app/' : '/',
    plugins: [react(), demo && demoPages],
    build: {
      outDir: demo ? 'dist-demo' : 'dist', emptyOutDir: true,
      // The only lazy import is the CFD viewport. Let the demo drop it with its page.
      rolldownOptions: demo ? { output: { codeSplitting: false } } : undefined,
    },
  };
});
