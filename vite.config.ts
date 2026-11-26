import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 주소가 /FOR-INTERVIEW-techasset/ 아래라서 base 를 맞춘다.
export default defineConfig({
  plugins: [react()],
  base: '/FOR-INTERVIEW-techasset/',
});
