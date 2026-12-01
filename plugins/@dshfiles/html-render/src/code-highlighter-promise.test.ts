import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodeBlocks } from './code-blocks.js'
import { CodeHighlightLimits } from './code-highlighter-promise.js'
import { createHtmlRenderHost } from './test-host.js'
import { HtmlPageLimits, HtmlPageModel } from './html-page.js'

const publish = async (html: string, options: Parameters<typeof createHtmlRenderHost>[0] = {}) => {
  const host = await createHtmlRenderHost(options)
  try {
    const result = await host.run('html_render', { title: 'Code', html })
    expect(result.isError).toBe(false)
    return HtmlPageModel.decode(result.meta).html
  } finally {
    await host.dispose()
  }
}

const block = (language: string, code: string): string => `<pre><code class="language-${language}">${code}</code></pre>`
/** The text of the page's code blocks once the colour spans are removed. */
const codeText = (html: string): string =>
  CodeBlocks.find(html.replaceAll(/<\/?span[^>]*>/g, ''))
    .map(found => found.code)
    .join('\n')

describe('code highlighting', () => {
  it('colours a block that names its language and keeps its text', async () => {
    const source = `<h1>Demo</h1>${block('ts', 'const a: string = "&lt;b&gt; 🎉"\r\n// done &amp; dusted')}<p>after</p>`
    const html = await publish(source)
    expect(html).toContain('<span style="color:var(--shiki-token-keyword)">const</span>')
    expect(html).toContain('var(--shiki-token-comment)')
    expect(html.startsWith('<h1>Demo</h1><pre><code class="language-ts">')).toBe(true)
    expect(html.endsWith('</code></pre><p>after</p>')).toBe(true)
    expect(codeText(html)).toBe('const a: string = "<b> 🎉"\n// done & dusted')
  })

  it('reads the language from the pre element and colours markup languages', async () => {
    const html = await publish('<pre class="lang-html"><code>&lt;a href="#"&gt;x&lt;/a&gt;</code></pre>')
    expect(html).toContain('var(--shiki-token-')
    expect(html).not.toContain('<a href')
  })

  it.each([
    ['no language', '<pre><code>const a = 1</code></pre>'],
    ['an unknown language', block('nope', 'const a = 1')],
    ['markup the author already styled', block('ts', '<b>const</b> a = 1')],
    ['inline code', '<p><code class="language-ts">const a = 1</code></p>'],
    ['a block inside a script', `<script>const page = '${block('ts', 'const a = 1')}'</script>`],
    ['a block inside a comment', `<!-- ${block('ts', 'const a = 1')} -->`],
    ['a block over the code budget', block('ts', 'a\n'.repeat(CodeHighlightLimits.maxCodeCharacters))],
  ])('leaves %s as written', async (_label, source) => {
    expect(await publish(source)).toBe(source)
  })

  it('keeps a block plain when colouring it would outgrow the renderer cap', async () => {
    const code = block('ts', 'const a = 1;\n'.repeat(3_000))
    const source = `<!--${'x'.repeat(HtmlPageLimits.maxHtmlBytes - code.length - 7)}-->${code}`
    expect(await publish(source)).toBe(source)
  })

  it('publishes the page as written while the setting is off', async () => {
    const source = block('ts', 'const a = 1')
    expect(await publish(source, { settings: { highlightCode: false } })).toBe(source)
  })

  it('colours a workspace page shown with html_preview without changing the file', async () => {
    const host = await createHtmlRenderHost()
    try {
      const source = block('python', 'def f(): return 1')
      await writeFile(join(host.workspace, 'page.html'), source)
      const result = await host.run('html_preview', { path: 'page.html' })
      expect(result.isError).toBe(false)
      expect(JSON.stringify(result.meta)).toContain('--shiki-token-keyword')
      expect(await readFile(join(host.workspace, 'page.html'), 'utf8')).toBe(source)
    } finally {
      await host.dispose()
    }
  })
})
