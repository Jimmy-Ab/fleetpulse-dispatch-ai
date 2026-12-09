import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: {
          DEFAULT: '#0B1120',
          panel: '#111827',
          elevated: '#1E293B',
        },
      },
    },
  },
  plugins: [],
};

export default config;
