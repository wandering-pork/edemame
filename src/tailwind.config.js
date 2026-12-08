/**
 * Tailwind CSS config — compiled at build time (PostCSS, see postcss.config.js).
 *
 * This used to be an inline `tailwind.config = {...}` script in index.html
 * driving the Tailwind Play CDN (cdn.tailwindcss.com), which compiled
 * classes in the browser. That was a third-party runtime script with full
 * page access and no integrity check, and it injected styles at runtime, so
 * it blocked a strict Content-Security-Policy (see vercel.json). Tailwind
 * stays on v3 (the version the Play CDN served) so the output is unchanged.
 *
 * Build-time Tailwind only generates classes it can find as complete strings
 * in the files listed under `content` — never build a class name from parts
 * (e.g. `bg-${color}-500`); use a lookup of full class strings instead.
 *
 * @type {import('tailwindcss').Config}
 */
export default {
  content: [
    './index.html',
    './*.{ts,tsx}',
    './{components,contexts,lib,pages,repositories,services}/**/*.{ts,tsx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sniglet: ['"Archivo Black"', 'Archivo', 'system-ui', 'sans-serif'],
        'ibm-serif': ['Archivo', '"Helvetica Neue"', 'Helvetica', 'Arial', 'system-ui', 'sans-serif'],
        'ibm-sans': ['Archivo', '"Helvetica Neue"', 'Helvetica', 'Arial', 'system-ui', 'sans-serif'],
        sans: ['Archivo', '"Helvetica Neue"', 'Helvetica', 'Arial', 'system-ui', 'sans-serif'],
        display: ['"Archivo Black"', 'Archivo', 'system-ui', 'sans-serif'],
        // Editorial type roles ported from LandingPage's "Chaptered
        // Editorial" register (see the .fl-* CSS variables there),
        // for aligning the logged-in app's own visual language —
        // serif for section headings, IBM Plex Mono strictly for
        // machine-readable values (codes, dates, IDs), JetBrains Mono
        // reserved for AI-attributed values.
        serif: ['Fraunces', 'Georgia', '"Times New Roman"', 'serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
        'mono-ai': ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      colors: {
        slate: {
          950: '#020617',
        },
        // Professional brand colors from the new logo
        'edamame': {
          DEFAULT: '#29B767',
          50: '#f1fcf4',
          100: '#def9e6',
          200: '#bef1cf',
          300: '#8ee4ae',
          400: '#56ce85',
          500: '#29B767', // Brand Primary Green
          600: '#2db067',
          700: '#1d814c',
          800: '#1b663f',
          900: '#175435',
          dark: '#22201D', // Brand Deep Charcoal
          sidebar: '#2DB067', // Sidebar color
        },
        'status-success': '#10B981',
        'status-warning': '#F59E0B',
        'status-danger': '#EF4444',
        'status-info': '#3B82F6',
        // Editorial surface/ink palette ported from LandingPage's
        // --paper/--ink/--plate CSS variables, additive to the
        // existing edamame/slate system so the landing page's
        // self-contained .fl-* styles are unaffected.
        paper: {
          DEFAULT: '#F1F3EF',
          2: '#E7EBE4',
        },
        ink: {
          DEFAULT: '#101614',
          soft: '#56635C',
          // Solid (non-opacity) low-emphasis tier for micro-labels/timestamps —
          // 3.5-3.8:1 contrast on paper/paper-2. Never use ink-soft with an
          // opacity modifier for real text: it silently breaks contrast as
          // backgrounds vary. See CLAUDE.md-adjacent design review notes.
          faint: '#737E77',
        },
        plate: {
          DEFAULT: '#0D1A13',
          ink: '#EDF2EC',
          'ink-soft': '#A2B7AA',
          'ink-faint': '#718479',
          card: '#17251E',
        },
      }
    }
  }
};
