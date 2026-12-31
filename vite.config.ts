import { defineConfig } from 'vite';

// base './' keeps every asset path relative, so the built site works from a
// GitHub Pages project sub-folder (https://user.github.io/saboot-lab/)
// as well as from a domain root.
export default defineConfig({
  base: './',
  worker: {
    format: 'es',
  },
});
