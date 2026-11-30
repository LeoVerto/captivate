/**
 * Side-effect import: prepares the jsdom document for src/remote/index.tsx,
 * which mounts into `#root` as soon as it is evaluated.
 *
 *   import 'test/helpers/remoteMountPoint' // must come before the next line
 *   import './index'
 *
 * Imports run in source order (also after Vitest hoists `vi.mock`), so the
 * stubs and the `#root` element exist before the client module runs.
 */
import { installDomStubs } from './rendererDom'

installDomStubs()
document.body.innerHTML = '<div id="root"></div>'
