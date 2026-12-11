import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

let cached

/**
 * Load the portable browser bundle and poster once per host process.
 * @returns {Promise<{script: string, poster: string}>} Inline-only previews.
 */
export function loadV8Visual() {
  if (!cached) {
    const text = (file) => readFile(file, 'utf8')
    cached = Promise.all([
      import('esbuild'), readFile(new URL('./poster.jpg', import.meta.url)),
      text(new URL('./TEARDOWN-LICENSE', import.meta.url)),
      text(new URL('../LICENSE', import.meta.resolve('three'))),
    ]).then(async ([{ build }, image, teardownLicense, threeLicense]) => {
      const bundle = await build({
        entryPoints: [fileURLToPath(new URL('./hero.js', import.meta.url))],
        bundle: true, minify: true, platform: 'browser', format: 'iife', target: 'es2022',
        legalComments: 'inline', write: false,
        banner: { js: '/*!\n' + teardownLicense + '\n' + threeLicense + '\n*/' },
      })
      return { script: bundle.outputFiles[0].text, poster: 'data:image/jpeg;base64,' + image.toString('base64') }
    }).catch((error) => { cached = undefined; throw error })
  }
  return cached
}
