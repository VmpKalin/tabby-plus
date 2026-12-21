// The sanitiser runs on parse5's tree here (an HTML5 parser that builds the same tree a browser does);
// in the app it runs on an inert document from DOMParser.
import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { parseFragment, serialize } from 'parse5'
import { HtmlTreeAdapter, renderMarkdown, safeHttpUrl, sanitizeTree } from '../src/model/markdown'

/* eslint-disable @typescript-eslint/no-explicit-any */
const adapter: HtmlTreeAdapter<any> = {
    childNodes: node => [...node.childNodes ?? []],
    nodeType: node => node.nodeName === '#text' ? 'text' : node.tagName ? 'element' : 'other',
    tagName: node => node.tagName.toLowerCase(),
    attributes: node => node.attrs.map((x: any) => ({ name: x.name, value: x.value })),
    removeAttribute: (node, name) => { node.attrs = node.attrs.filter((x: any) => x.name !== name) },
    setAttribute: (node, name, value) => { node.attrs = [...node.attrs.filter((x: any) => x.name !== name), { name, value }] },
    remove: node => {
        const siblings = node.parentNode.childNodes
        siblings.splice(siblings.lastIndexOf(node), 1)
    },
    unwrap: node => {
        const siblings = node.parentNode.childNodes
        const children = node.childNodes ?? []
        for (const child of children) {
            child.parentNode = node.parentNode
        }
        siblings.splice(siblings.indexOf(node), 1, ...children)
    },
}

function clean (html: string): string {
    const fragment = parseFragment(html)
    sanitizeTree(fragment, adapter)
    return serialize(fragment)
}

const render = (markdown: string) => clean(renderMarkdown(markdown))

/** Every element and attribute left in the result */
function inventory (html: string): { tags: Set<string>, attributes: string[] } {
    const tags = new Set<string>()
    const attributes: string[] = []
    const walk = (node: any) => {
        for (const child of node.childNodes ?? []) {
            if (child.tagName) {
                tags.add(child.tagName)
                for (const a of child.attrs) {
                    attributes.push(`${child.tagName}[${a.name}=${a.value}]`)
                }
            }
            walk(child)
        }
    }
    walk(parseFragment(html))
    return { tags, attributes }
}

const SAFE_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'em', 'strong', 'del', 's', 'b', 'i', 'a', 'hr', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span'])

function assertSafe (html: string): void {
    const { tags, attributes } = inventory(html)
    for (const tag of tags) {
        assert.ok(SAFE_TAGS.has(tag), `tag <${tag}> in ${html}`)
    }
    for (const attribute of attributes) {
        assert.match(attribute, /^(a\[href=https?:\/\/|a\[(title|rel)=|span\[(class|title)=|t[hd]\[align=(left|center|right)\]|ol\[start=\d+\])/, `attribute ${attribute}`)
    }
    // Text and attribute values may contain anything, escaped: only the parsed structure counts
}

test('ordinary Markdown renders', () => {
    const html = render('# Title\n\nSome *em* and **strong** and `code`.\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n```js\nlet x = 1 < 2\n```\n\n[site](https://example.com "Example")')
    assert.match(html, /<h1>Title<\/h1>/)
    assert.match(html, /<em>em<\/em>/)
    assert.match(html, /<span class="md-task">☑<\/span>/)
    assert.match(html, /<th align="left">a<\/th>/)
    assert.match(html, /<pre><code>let x = 1 &lt; 2/)
    assert.match(html, /<a href="https:\/\/example.com\/" rel="noopener noreferrer" title="https:\/\/example.com\/">site<\/a>/)
    assertSafe(html)
})

const ATTACKS: string[] = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<IMG SRC="javascript:alert(1)">',
    '<svg onload=alert(1)><circle r=10></circle></svg>',
    '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
    '<iframe src="https://evil.example"></iframe>',
    '<object data="x.swf"></object><embed src="x">',
    '<form action="https://evil.example"><input name=p><button>go</button></form>',
    '<style>body{display:none}</style>',
    '<p style="background:url(https://evil.example/t.png)">x</p>',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="jav&#x09;ascript:alert(1)">click</a>',
    '<a href="&#106;avascript:alert(1)">click</a>',
    '<a href=" JaVaScRiPt:alert(1)">click</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">click</a>',
    '<a href="vbscript:msgbox(1)">click</a>',
    '<a href="//evil.example/path">protocol-relative</a>',
    '<a href="file:///etc/passwd">file</a>',
    '<a href="https://ok.example" onclick="alert(1)" target="_top">ok</a>',
    '<div onmouseover="alert(1)">hover</div>',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    '<template><img src=x onerror=alert(1)></template>',
    '<!-- <img src=x onerror=alert(1)> -->',
    '<base href="https://evil.example/"><link rel=stylesheet href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example">',
    '<video src="https://evil.example/v.mp4" poster="https://evil.example/p.png"></video><audio src="x"></audio>',
    '<span class="btn btn-danger position-fixed" title="ok">styled</span>',
    '<table background="https://evil.example/t.png"><tr><td align="javascript:x">c</td></tr></table>',
    '<details open ontoggle=alert(1)><summary>s</summary>text</details>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '<<script>script>alert(1)<</script>/script>',
    '<a href="https://ok.example"><img src="https://evil.example/pixel.png"></a>',
    '<isindex action="javascript:alert(1)" type=image>',
    `${'<div>'.repeat(200)}deep${'</div>'.repeat(200)}`,
    `${'<b>'.repeat(200)}deep${'</b>'.repeat(200)}`,
]

test('raw HTML in Markdown is shown as text, never as markup', () => {
    for (const attack of ATTACKS) {
        const html = render(attack)
        assertSafe(html)
    }
    assert.match(render('<script>alert(1)</script>'), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.match(render('inline <img src=x onerror=alert(1)> html'), /inline &lt;img src=x onerror=alert\(1\)&gt; html/)
})

test('the allow-list pass alone cleans hostile HTML', () => {
    for (const attack of ATTACKS) {
        assertSafe(clean(attack))
    }
    assert.equal(clean('<a href="javascript:alert(1)">x</a>'), '<a rel="noopener noreferrer">x</a>')
    assert.equal(clean('<div onclick="x">keep <b>text</b></div>'), 'keep <b>text</b>', 'unknown elements are unwrapped, their text stays')
    assert.equal(clean('<script>gone()</script>after'), 'after', 'dropped elements go with their contents')
    assert.equal(clean('<span class="md-image evil">x</span>'), '<span class="md-image">x</span>')
    const deep = clean(`${'<b>'.repeat(200)}deep${'</b>'.repeat(200)}`)
    assert.ok((deep.match(/<b>/g) ?? []).length <= 64, 'nesting is capped')
})

test('links: only absolute http and https', () => {
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:x', 'java\nscript:x', 'java\tscript:x', ' javascript:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '//evil.example', '/relative', 'relative.md', '#anchor', 'mailto:a@b.c', 'http://', 'https://\u202eevil', '']) {
        assert.equal(safeHttpUrl(bad), null, bad)
    }
    assert.equal(safeHttpUrl('https://example.com/a b'), 'https://example.com/a%20b')
    assert.equal(safeHttpUrl('HTTP://Example.com'), 'http://example.com/')
    // A relative link is shown as text with its target as a tooltip
    assert.equal(render('[docs](./docs/x.md)'), '<p><span class="md-link-text" title="./docs/x.md">docs</span></p>\n')
    assertSafe(render('[x](javascript:alert(1)) [y](<javascript:alert(1)>) [z](data:text/html,<script>)'))
    assertSafe(render('<https://ok.example> and <javascript:alert(1)> and www.example.com'))
})

test('images are never loaded: they become their alt text and address', () => {
    const html = render('![a cat](https://example.com/cat.png "t") ![](data:image/png;base64,AAAA) ![x](javascript:alert(1))')
    assert.doesNotMatch(html, /<img/)
    assert.match(html, /<span class="md-image">\[image: a cat\] https:\/\/example.com\/cat.png<\/span>/)
    assert.match(html, /\[image\] data:image\/png;base64,AAAA/)
    assertSafe(html)
    assertSafe(render('[![badge](https://img.example/b.svg)](https://example.com)'))
    assert.doesNotMatch(render('![x"><img src=x onerror=alert(1)>](https://e.x/a.png)'), /<img/)
})

test('a very long text is cut, not rendered whole', () => {
    const started = Date.now()
    const html = render(`${'word '.repeat(200000)}`)
    assert.ok(html.length < 700 * 1024)
    assert.ok(Date.now() - started < 5000)
})

test('text made to freeze the parser is cut short and still shown, escaped', () => {
    const hostile = [
        '*a **b '.repeat(70000), '_a '.repeat(150000), '[a]('.repeat(120000), '['.repeat(400000), '<a '.repeat(150000),
        Array.from({ length: 400 }, () => '*a **b '.repeat(70) + '<img src=x onerror=x>').join('\n\n'),
    ]
    for (const text of hostile) {
        const started = Date.now()
        const html = renderMarkdown(text)
        assert.ok(Date.now() - started < 5000, `${text.substring(0, 10)}: ${Date.now() - started} ms`)
        assert.doesNotMatch(html, /<img/)
        assert.ok(html.length > 0)
    }
    // With no time left everything inline is plain, escaped text
    assert.match(renderMarkdown('## A **b** <script>x</script>', -1), /<h2>A \*\*b\*\* &lt;script&gt;x&lt;\/script&gt;<\/h2>/)
    // A reference defined further down still resolves
    assert.match(renderMarkdown('[a][r]\n\n[r]: https://example.com/z'), /href="https:\/\/example.com\/z"/)
})

test('the tooltip of a link is its real address, whatever title it claims', () => {
    const html = render('[bank](https://evil.example/x "https://bank.example")')
    assert.match(html, /href="https:\/\/evil.example\/x"/)
    assert.match(html, /title="https:\/\/evil.example\/x"/)
    assert.doesNotMatch(html, /bank\.example/)
    assert.doesNotMatch(clean('<a href="https://evil.example" title="https://bank.example">x</a><a title="https://bank.example">y</a>'), /bank\.example/)
})

test('more nodes than the limit: cut in one pass, quickly', () => {
    interface Fake { tag: string|null, children: Fake[], parent: Fake|null, removed: boolean }
    const node = (tag: string|null, children: Fake[] = []): Fake => {
        const result: Fake = { tag, children, parent: null, removed: false }
        children.forEach(x => { x.parent = result })
        return result
    }
    let reads = 0
    const fake: HtmlTreeAdapter<Fake> = {
        childNodes: x => { reads += x.children.length; return [...x.children] },
        nodeType: x => x.tag ? 'element' : 'text',
        tagName: x => x.tag!,
        attributes: () => [],
        removeAttribute: () => undefined,
        setAttribute: () => undefined,
        remove: x => { x.removed = true },
        unwrap: () => undefined,
    }
    const root = node('body', [node('p', Array.from({ length: 200000 }, () => node('code', [node(null)]))), node('p')])
    assert.equal(sanitizeTree(root, fake), true)
    assert.ok(reads < 300000, `${reads} children read`)
    assert.ok(root.children[0].children[100000].removed && root.children[1].removed)
    assert.equal(root.children[0].children[100].removed, false)

    const started = Date.now()
    const html = render('`a` '.repeat(131072))
    assert.ok(Date.now() - started < 20000, `${Date.now() - started} ms`)
    assert.ok((html.match(/<code>/g) ?? []).length <= 50000)
    assert.equal(sanitizeTree(parseFragment('<p>short</p>'), adapter), false)
})
