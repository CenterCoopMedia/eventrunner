import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadingScreenHtml } from './src/lib/loadingScreenMarkup.js';

export { loadingScreenHtml };

/** Vite plugin: writes the mode script into <head> and the intro at the top of <body> for a built site. */
export default function loadingScreen({ generatedDir, bucket = '', site = '' }) {
  return {
    name: 'loading-screen',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { eventConfig, theme } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        const intro = loadingScreenHtml({ theme, eventName: eventConfig?.name, bucket, site });
        if (!intro) return html;
        // The mode script goes in <head>, so no paint can come before it;
        // the screen itself opens <body>. Callbacks, so `$&` in a name stays
        // literal text.
        const at = intro.indexOf('<div id="site-intro"');
        return html
          .replace('</head>', () => `  ${intro.slice(0, at)}\n  </head>`)
          .replace('<body>', () => `<body>\n    ${intro.slice(at)}`);
      },
    },
  };
}
