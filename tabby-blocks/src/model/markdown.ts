/**
 * Markdown from command output to HTML that is safe to show. The text is untrusted, so there are
 * three layers, each enough on its own for the common cases:
 *
 * 1. `renderMarkdown`: marked with a renderer that escapes every piece of raw HTML instead of
 *    passing it on, gives links an href only for http/https, and turns images into text.
 * 2. `sanitizeTree`: an allow-list pass over the parsed result (an inert document at run time):
 *    unknown elements go, dangerous ones with their contents, every attribute that is not on the
 *    list goes, hrefs are checked again.
 * 3. Angular's DomSanitizer, by way of the [innerHTML] binding.
 */
import type { Tokens } from 'marked'
// By path, like tabby-settings: for the bare name webpack takes the package's UMD build, which it sees no exports in
import { Marked } from '../../node_modules/marked/lib/marked.esm.js'

/** Longest Markdown text that is rendered; the rest is cut */
export const MAX_MARKDOWN_CHARS = 512 * 1024

export function escapeHtml (text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/* eslint-disable no-control-regex */
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
/* eslint-enable no-control-regex */

/**
 * The URL if it is an absolute http or https URL, else null. Relative, protocol-relative,
 * javascript:, data:, vbscript:, file: and anything with control characters are refused.
 */
export function safeHttpUrl (href: string|null|undefined): string|null {
    if (typeof href !== 'string') {
        return null
    }
    const text = href.trim()
    if (!text || text.length > 4096 || CONTROL.test(text) || !/^https?:\/\//i.test(text)) {
        return null
    }
    try {
        const url = new URL(text)
        if (url.protocol !== 'http:' && url.protocol !== 'https:' || !url.hostname) {
            return null
        }
        return url.href
    } catch {
        return null
    }
}

/** Class names the renderer itself puts on elements; no other class survives */
export const MARKDOWN_CLASSES = ['md-image', 'md-link-text', 'md-task']

function createMarked (): Marked {
    return new Marked({
        async: false,
        gfm: true,
        breaks: false,
        renderer: {
            // Raw HTML, block or inline, is shown as text
            html (token: Tokens.HTML|Tokens.Tag): string {
                return escapeHtml(token.text)
            },
            link (token: Tokens.Link): string {
                const text = this.parser.parseInline(token.tokens)
                const url = safeHttpUrl(token.href)
                // The tooltip is where the link really goes, never the title the text gives it
                if (!url) {
                    return `<span class="md-link-text" title="${escapeHtml(token.href)}">${text}</span>`
                }
                return `<a href="${escapeHtml(url)}" title="${escapeHtml(url)}">${text}</a>`
            },
            // Nothing is loaded from anywhere: an image is its alt text and its address
            image (token: Tokens.Image): string {
                const alt = token.text ? `[image: ${token.text}]` : '[image]'
                return `<span class="md-image">${escapeHtml(alt)} ${escapeHtml(token.href)}</span>`
            },
            checkbox (token: Tokens.Checkbox): string {
                return `<span class="md-task">${token.checked ? '☑' : '☐'}</span> `
            },
        },
    })
}

let instance: Marked|null = null

/**
 * marked's emphasis and link parsing is quadratic or worse in the number of delimiters in one
 * paragraph: 50 KB of `*a **b ` would freeze the window for many seconds. Text with more than
 * this many is shown as it is, and so is everything after the time is used up.
 */
const MAX_EMPHASIS = 500
const MAX_BRACKETS = 2000
const INLINE_BUDGET_MS = 1000

function count (text: string, characters: string): number {
    let result = 0
    for (const c of text) {
        if (characters.includes(c)) {
            result++
        }
    }
    return result
}

/**
 * Markdown to HTML with raw HTML escaped. Still to be passed through `sanitizeTree`. Throws when
 * the text is nested too deeply for marked; the caller then shows it as plain text.
 */
export function renderMarkdown (source: string, budgetMs = INLINE_BUDGET_MS): string {
    instance ??= createMarked()
    const text = source.substring(0, MAX_MARKDOWN_CHARS).replace(/\r\n?/g, '\n')
    const lexer = new instance.Lexer(instance.defaults)
    // What lexer.lex() does, with limits on the inline part
    lexer.blockTokens(text, lexer.tokens)
    const deadline = Date.now() + budgetMs
    for (const { src, tokens } of lexer.inlineQueue) {
        if (Date.now() < deadline && count(src, '*_~') <= MAX_EMPHASIS && count(src, '[') <= MAX_BRACKETS) {
            lexer.inlineTokens(src, tokens)
        } else {
            tokens.push({ type: 'text', raw: src, text: src, escaped: false })
        }
    }
    lexer.inlineQueue = []
    return instance.Parser.parse(lexer.tokens, instance.defaults)
}

// The allow-list pass

export interface HtmlAttribute {
    name: string
    value: string
}

/** The few operations the pass needs, so it runs on the browser's DOM and on parse5 in tests alike */
export interface HtmlTreeAdapter<N> {
    childNodes: (node: N) => N[]
    /** 'element', 'text', or 'other' (comments, processing instructions, doctypes) */
    nodeType: (node: N) => 'element'|'text'|'other'
    /** Lower case */
    tagName: (node: N) => string
    attributes: (node: N) => HtmlAttribute[]
    removeAttribute: (node: N, name: string) => void
    setAttribute: (node: N, name: string, value: string) => void
    /** Removes the node and everything in it */
    remove: (node: N) => void
    /** Replaces the node with its children */
    unwrap: (node: N) => void
}

export const ALLOWED_TAGS = new Set([
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
    'em', 'strong', 'del', 's', 'b', 'i', 'a', 'hr', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span',
])

/** Removed with everything in them: their contents are code, markup or a form, not text */
export const DROPPED_TAGS = new Set([
    'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input',
    'button', 'select', 'option', 'textarea', 'svg', 'math', 'template', 'noscript', 'noembed', 'noframes',
    'link', 'meta', 'base', 'img', 'image', 'picture', 'source', 'video', 'audio', 'track', 'canvas',
    'map', 'area', 'portal', 'xmp', 'plaintext', 'title', 'head', 'param', 'dialog', 'slot',
])

const ALLOWED_ATTRIBUTES: Record<string, string[]> = {
    a: ['href'],
    span: ['class', 'title'],
    th: ['align'],
    td: ['align'],
    ol: ['start'],
}

const ALIGN = new Set(['left', 'center', 'right'])
const MAX_DEPTH = 64
const MAX_NODES = 50000

function checkAttribute (tag: string, name: string, value: string): string|null {
    switch (name) {
        case 'href': return safeHttpUrl(value)
        case 'title': return value.substring(0, 1000)
        case 'align': return ALIGN.has(value.toLowerCase()) ? value.toLowerCase() : null
        case 'start': return /^\d{1,9}$/.test(value) ? value : null
        case 'class': {
            const classes = value.split(/\s+/).filter(x => MARKDOWN_CLASSES.includes(x))
            return tag === 'span' && classes.length ? classes.join(' ') : null
        }
        default: return null
    }
}

function cleanAttributes<N> (node: N, tag: string, adapter: HtmlTreeAdapter<N>): void {
    const allowed = ALLOWED_ATTRIBUTES[tag] ?? []
    let href: string|null = null
    for (const attribute of [...adapter.attributes(node)]) {
        const name = attribute.name.toLowerCase()
        const value = allowed.includes(name) ? checkAttribute(tag, name, attribute.value) : null
        adapter.removeAttribute(node, attribute.name)
        if (value !== null) {
            adapter.setAttribute(node, name, value)
            if (name === 'href') {
                href = value
            }
        }
    }
    if (tag === 'a') {
        adapter.setAttribute(node, 'rel', 'noopener noreferrer')
        if (href) {
            adapter.setAttribute(node, 'title', href)
        }
    }
}

/**
 * Cleans the children of `root` in place: only allowed elements and attributes are left, text
 * stays text. Elements nested deeper than 64 levels are removed, and so is everything after the
 * first 50,000 nodes; returns true when that happened. One pass: the children of a node are read once.
 */
export function sanitizeTree<N> (root: N, adapter: HtmlTreeAdapter<N>): boolean {
    let visited = 0
    const clean = (parent: N, depth: number): void => {
        // What is still to do, last first; children of an unwrapped element take its place
        const queue = adapter.childNodes(parent).reverse()
        while (queue.length) {
            if (visited >= MAX_NODES) {
                for (const rest of queue) {
                    adapter.remove(rest)
                }
                visited++
                return
            }
            const node = queue.pop()!
            visited++
            const type = adapter.nodeType(node)
            if (type === 'text') {
                continue
            }
            const tag = type === 'element' ? adapter.tagName(node) : ''
            if (type === 'other' || DROPPED_TAGS.has(tag) || depth >= MAX_DEPTH) {
                adapter.remove(node)
            } else if (!ALLOWED_TAGS.has(tag)) {
                for (const child of adapter.childNodes(node).reverse()) {
                    queue.push(child)
                }
                adapter.unwrap(node)
            } else {
                cleanAttributes(node, tag, adapter)
                clean(node, depth + 1)
            }
        }
    }
    clean(root, 0)
    return visited > MAX_NODES
}
