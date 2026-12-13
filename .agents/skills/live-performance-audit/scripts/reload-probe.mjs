// Initial load and reload under the same read guard. This is not a warm-cache benchmark.
import { main } from './har-capture.mjs'

await main('reload')
