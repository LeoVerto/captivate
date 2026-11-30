/**
 * Harness self-test (unit): main-process code never imports shader, style,
 * image/font, .db or .txt files. Vitest has loaders for them (they mirror the
 * renderer webpack config), but webpack.config.main has none, so such an
 * import would pass tests and then break the main build. vitest.config.mts also
 * refuses to resolve them from src/main; this scan covers files no test imports.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const MAIN_DIR = path.resolve(__dirname, '..', '..', 'src', 'main')
const LOADER_ONLY = /\.(frag|vert|db|txt|css|s[ac]ss|less|png|svg|jpe?g|gif|webp|ico|bmp|woff2?|eot|ttf|otf)(\?.*)?$/i
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full)
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [full] : []
  })
}

describe('src/main imports', () => {
  it('has no imports that need a renderer-only webpack loader', () => {
    const files = sourceFiles(MAIN_DIR)
    expect(files.length).toBeGreaterThan(10)
    const offending: string[] = []
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      for (const match of text.matchAll(SPECIFIER)) {
        if (LOADER_ONLY.test(match[1])) {
          offending.push(`${path.relative(MAIN_DIR, file)}: ${match[1]}`)
        }
      }
    }
    expect(offending).toEqual([])
  })
})
