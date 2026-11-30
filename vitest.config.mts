/**
 * Vitest configuration for Captivate 2.
 *
 * Projects (run one with `npx vitest run --project <name>`):
 *   unit        node env   src/{shared,main,math}/**\/*.test.ts,
 *                          test/harness/**\/*.node.test.ts
 *   unit-dom    jsdom env  src/{renderer,remote,visualizer}/**\/*.test.ts(x),
 *                          test/harness/**\/*.dom.test.ts(x)
 *   integration node env   test/integration/**\/*.test.ts (serial, long timeouts)
 *
 * Module resolution mirrors .erb/configs/webpack.config.base.ts + the renderer
 * prod config: bare `shared/…` etc. imports from src/, raw-string shader/db/txt
 * imports, stubbed styles/assets, a single `three` instance, and fakes for every
 * native / Electron module in the node projects (in unit-dom importing one
 * throws). See docs/testing/README.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.join(rootDir, 'src')
const fakesDir = path.join(rootDir, 'test', 'fakes')
const setupDir = path.join(rootDir, 'test', 'setup')

// ---------------------------------------------------------------------------
// Loaders that webpack provides and Vite does not (or does differently)
// ---------------------------------------------------------------------------

const RAW_RE = /\.(frag|vert|db|txt)$/i
const STYLE_RE = /\.(css|s[ac]ss|less)$/i
const ASSET_RE = /\.(png|svg|jpe?g|gif|webp|ico|bmp|woff2?|eot|ttf|otf)$/i
const RAW_PREFIX = '\0captivate-raw:'
const STYLE_PREFIX = '\0captivate-style:'
const ASSET_PREFIX = '\0captivate-asset:'

function stripQuery(id: string) {
  const q = id.indexOf('?')
  return q === -1 ? id : id.slice(0, q)
}

const mainDir = path.join(srcDir, 'main') + path.sep

/**
 * - `.frag/.vert/.db/.txt` -> `export default "<file contents>"` (webpack raw-loader)
 * - css/scss/sass/less     -> identity-obj-proxy (`styles.foo === 'foo'`)
 * - images/fonts           -> repo-relative path string (webpack asset/resource)
 *
 * Only the renderer/visualizer/remote webpack configs have these loaders. The
 * main-process config (webpack.config.main.*) has none, so an import of one of
 * these files from src/main/** would break the main build; it is an error here
 * too instead of silently working. (test/harness/mainProcessImports.node.test.ts
 * also scans src/main statically.)
 */
function captivateLoaders(): Plugin {
  return {
    name: 'captivate-webpack-loaders',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const bare = stripQuery(source)
      const kind = RAW_RE.test(bare)
        ? RAW_PREFIX
        : STYLE_RE.test(bare)
          ? STYLE_PREFIX
          : ASSET_RE.test(bare)
            ? ASSET_PREFIX
            : null
      if (kind === null || source.includes('?')) return null
      if (importer !== undefined && stripQuery(importer).startsWith(mainDir)) {
        this.error(
          `main-process code must not import '${source}' (from ${path.relative(rootDir, importer)}): ` +
            'webpack.config.main has no raw/style/asset loader for it'
        )
      }
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      })
      const file = resolved?.id ?? path.resolve(path.dirname(importer ?? rootDir), source)
      return kind + file
    },
    load(id) {
      if (id.startsWith(RAW_PREFIX)) {
        const file = id.slice(RAW_PREFIX.length)
        this.addWatchFile(file)
        return `export default ${JSON.stringify(fs.readFileSync(file, 'utf8'))}`
      }
      if (id.startsWith(STYLE_PREFIX)) {
        return [
          'const styles = new Proxy({}, {',
          "  get: (_t, key) => (key === '__esModule' ? false : String(key)),",
          '})',
          'export default styles',
        ].join('\n')
      }
      if (id.startsWith(ASSET_PREFIX)) {
        const file = id.slice(ASSET_PREFIX.length)
        const rel = path.relative(rootDir, file).split(path.sep).join('/')
        return `export default ${JSON.stringify(rel)}`
      }
      return null
    },
  }
}

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------

/** tsconfig `baseUrl: ./src` + webpack `resolve.modules: [src, node_modules]`. */
const srcAliases = ['shared', 'renderer', 'main', 'math', 'visualizer', 'remote', 'types', 'images'].map(
  (dir) => ({
    find: new RegExp(`^${dir}/`),
    replacement: `${path.join(srcDir, dir)}/`,
  })
)

const threeModule = path.join(rootDir, 'node_modules/three/build/three.module.js')
const threeAliases = [
  // Same file webpack aliases `three$` to; three/examples/jsm import 'three'
  // which Node resolves to this same file, so there is one instance.
  { find: /^three$/, replacement: threeModule },
  // Source imports some addons without `.js` (webpack tolerates it, Node's
  // exports map does not).
  {
    find: /^three\/examples\/jsm\/(.*?)(\.js)?$/,
    replacement: path.join(rootDir, 'node_modules/three/examples/jsm/$1.js'),
  },
]

/**
 * Native / Electron / node-only modules. In the node projects (`unit`,
 * `integration`) they resolve to fakes; in `unit-dom` importing one throws
 * (see forbidInRenderer), because the sandboxed renderer and the web remote
 * cannot load them.
 */
const nativeFakes: Record<string, string> = {
  electron: 'electron.ts',
  'node-link': 'nodeLink.ts',
  midi: 'midi.ts',
  '@julusian/midi': 'midi.ts',
  serialport: 'serialport.ts',
  'multicast-dns': 'multicastDns.ts',
  usb: 'usb.ts',
  koffi: 'koffi.ts',
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

const nativeFakeAliases = Object.entries(nativeFakes).map(([name, file]) => ({
  find: new RegExp(`^${escapeRe(name)}$`),
  replacement: path.join(fakesDir, file),
}))

/** Applied to every project. */
const alias = [
  { find: /^test\//, replacement: `${path.join(rootDir, 'test')}/` },
  // Deterministic ids everywhere (main and renderer both use nanoid).
  { find: /^nanoid$/, replacement: path.join(fakesDir, 'nanoid.ts') },
  ...threeAliases,
  ...srcAliases,
]

const FORBIDDEN_PREFIX = '\0captivate-forbidden-in-renderer:'

/**
 * unit-dom only: importing a native / Electron module throws on import, like
 * it would in the sandboxed renderer or the web remote. Type-only imports are
 * erased by the transform and never reach this. The `window.electron` preload
 * bridge fake (test/fakes/preloadBridge.ts) is how renderer code talks to main.
 */
function forbidInRenderer(modules: string[]): Plugin {
  return {
    name: 'captivate-forbid-natives-in-renderer',
    enforce: 'pre',
    resolveId(source) {
      const name = modules.find((m) => source === m || source.startsWith(`${m}/`))
      return name === undefined ? null : FORBIDDEN_PREFIX + source
    },
    load(id) {
      if (!id.startsWith(FORBIDDEN_PREFIX)) return null
      const name = id.slice(FORBIDDEN_PREFIX.length)
      const message =
        `renderer code must not import '${name}'; use window.electron / ipc ` +
        '(unit-dom stub, see docs/testing/README.md "Fakes")'
      return `throw new Error(${JSON.stringify(message)})`
    },
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const commonSetup = path.join(setupDir, 'common.ts')
const nodeSetup = [path.join(setupDir, 'nativeModules.ts'), commonSetup, path.join(setupDir, 'node.ts')]

export default defineConfig({
  plugins: [captivateLoaders()],
  resolve: {
    alias,
    extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
  },
  define: {
    // webpack EnvironmentPlugin defaults
    'process.env.DEBUG_PROD': JSON.stringify('false'),
  },
  test: {
    // Explicit imports (`import { describe, it, expect } from 'vitest'`).
    globals: false,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    // Upper bound for teardown so a leaked handle cannot hang CI forever.
    teardownTimeout: 10_000,
    // Node >= 25 ships a global `localStorage`/`sessionStorage` (Web Storage).
    // Without a backing file it exists but has no working methods, which
    // breaks `typeof localStorage === 'undefined'` guards in node projects and
    // would shadow jsdom's storage in unit-dom. Electron 41's main process
    // (Node 24) has no localStorage, so turn it off everywhere.
    execArgv: ['--no-experimental-webstorage'],
    coverage: {
      provider: 'v8',
      reportsDirectory: path.join(rootDir, 'coverage'),
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.d.ts',
        'src/node_modules/**',
        'src/main/preload.js',
        'src/main/engine/visualizer_preload.js',
      ],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: [
            'src/shared/**/*.test.ts',
            'src/main/**/*.test.ts',
            'src/math/**/*.test.ts',
            // Harness self-tests that must run in the node unit project.
            'test/harness/**/*.node.test.ts',
          ],
          setupFiles: nodeSetup,
        },
        resolve: { alias: nativeFakeAliases },
      },
      {
        extends: true,
        plugins: [forbidInRenderer(Object.keys(nativeFakes))],
        test: {
          name: 'unit-dom',
          environment: 'jsdom',
          include: [
            'src/renderer/**/*.test.{ts,tsx}',
            'src/remote/**/*.test.{ts,tsx}',
            'src/visualizer/**/*.test.{ts,tsx}',
            // Harness self-tests that must run under jsdom.
            'test/harness/**/*.dom.test.{ts,tsx}',
          ],
          setupFiles: [commonSetup, path.join(setupDir, 'dom.ts')],
          environmentOptions: {
            jsdom: { url: 'http://localhost/' },
          },
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.test.ts'],
          setupFiles: nodeSetup,
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
        resolve: { alias: nativeFakeAliases },
      },
    ],
  },
})
