import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { host: '127.0.0.1', watch: { ignored: ['**/src-tauri/**'] } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Keep the large, stable dependencies separate from the application.
          // Keep each library's helpers with it and share just one React runtime.
          includeDependenciesRecursively: true,
          groups: [
            { name: 'paper', test: /node_modules[\\/]paper[\\/]/ },
            {
              name: 'editor',
              test: /node_modules[\\/](?:@lexical|lexical)[\\/]/,
            },
            {
              name: 'canvas',
              test: /node_modules[\\/](?:@xyflow|d3-[\w-]+|zustand)[\\/]/,
            },
            {
              name: 'react',
              priority: 10,
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
