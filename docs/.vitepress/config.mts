import { defineConfig } from 'vitepress';

// The docs site publishes to GitHub Pages as a project site:
// https://brandenk514.github.io/Mediarr/ (issue #51). `base` must match the
// project path exactly or every built asset link 404s.
export default defineConfig({
  lang: 'en-US',
  title: 'Mediarr',
  description:
    'Self-hosted media management suite for TV, movies, music, and books — modular, Postgres + Redis backed, one app instead of five.',
  base: '/Mediarr/',
  themeConfig: {
    nav: [
      { text: 'Home', link: '/' },
      {
        text: 'Guide',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Configuration', link: '/configuration' },
        ],
      },
      { text: 'Architecture', link: '/architecture' },
      {
        text: 'Modules',
        items: [
          { text: 'TV', link: '/modules/tv' },
          { text: 'Movies', link: '/modules/movies' },
          { text: 'Music', link: '/modules/music' },
          { text: 'Books', link: '/modules/books' },
        ],
      },
      {
        text: 'Operations',
        items: [
          { text: 'Deployment', link: '/operations/deployment' },
          { text: 'Backups & restore', link: '/operations/backups' },
          { text: 'Upgrades & rollbacks', link: '/operations/upgrades' },
        ],
      },
    ],
    sidebar: [
      {
        text: 'Guide',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Configuration', link: '/configuration' },
        ],
      },
      {
        text: 'Architecture',
        items: [{ text: 'Architecture overview', link: '/architecture' }],
      },
      {
        text: 'Modules',
        items: [
          { text: 'TV', link: '/modules/tv' },
          { text: 'Movies', link: '/modules/movies' },
          { text: 'Music', link: '/modules/music' },
          { text: 'Books', link: '/modules/books' },
        ],
      },
      {
        text: 'Operations',
        items: [
          { text: 'Deployment', link: '/operations/deployment' },
          { text: 'Backups & restore', link: '/operations/backups' },
          { text: 'Upgrades & rollbacks', link: '/operations/upgrades' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/brandenk514/Mediarr' }],
    outline: { label: 'On this page' },
    docFooter: { prev: 'Previous', next: 'Next' },
  },
});