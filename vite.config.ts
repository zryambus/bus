import { defineConfig } from 'vite'

// Relative paths: on GitHub Pages the game lives in a folder (/bus/), not at the root.
export default defineConfig({ base: './' })
