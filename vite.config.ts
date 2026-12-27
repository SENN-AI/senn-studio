import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: 'legacy-regression',
      apply: () => mode === 'legacy',
      enforce: 'pre',
      transform(css, id) {
        // Preserve the old cascade: styles → legacy controls → schedule cards → motion.
        if (id.endsWith('/src/today-layout.css')) return '@import "./product.css";\n' + css
      },
      transformIndexHtml: {
        order: 'pre',
        handler: (html) => html.replace('src/director/entry.tsx', 'src/main.tsx'),
      },
    },
  ],
  build: {
    outDir: 'dist',
    assetsDir: mode === 'legacy' ? 'assets' : 'ui',
    rollupOptions: { input: mode === 'legacy' ? 'index.html' : { index: 'index.html', output: 'output.html' } },
    emptyOutDir: true,
  },
}))
