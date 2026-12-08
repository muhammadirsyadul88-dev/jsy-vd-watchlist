/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#100b12',
        panel: '#1b121e',
        rose: '#ec4899',
      },
    },
  },
  plugins: [],
}
