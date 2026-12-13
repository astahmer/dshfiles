// Only use synthetic fixture rows. The shared metadata gate blocks unreviewed Host operations.
import { main } from './har-capture.mjs'

await main('switch')
