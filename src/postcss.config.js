// Compiles Tailwind at build time (see tailwind.config.js for why it's no
// longer loaded from the Play CDN).
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
