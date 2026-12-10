import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true, // לא לגלוש לפורט אחר - מונע התנגשות עם פרויקטים אחרים
    proxy: {
      // כל קריאה ל-/api מנותבת לשרת ה-Node
      // בשרת הייצור 3005 תפוס על ידי הקונטיינר החי, ושרת הבדיקה עולה על 3055 (סקיל smoke).
      '/api': `http://localhost:${process.env.API_PORT || 3005}`,
    },
  },
});
