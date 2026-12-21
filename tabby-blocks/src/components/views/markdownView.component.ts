import { Component, Input, OnChanges, SecurityContext } from '@angular/core'
import { DomSanitizer } from '@angular/platform-browser'
import { PlatformService } from 'tabby-core'

import { HtmlTreeAdapter, MAX_MARKDOWN_CHARS, renderMarkdown, safeHttpUrl, sanitizeTree } from '../../model/markdown'

/** The allow-list pass on the browser's own DOM */
const DOM_ADAPTER: HtmlTreeAdapter<Node> = {
    childNodes: node => Array.from(node.childNodes),
    nodeType: node => node.nodeType === Node.ELEMENT_NODE ? 'element' : node.nodeType === Node.TEXT_NODE ? 'text' : 'other',
    tagName: node => (node as Element).localName.toLowerCase(),
    attributes: node => Array.from((node as Element).attributes).map(x => ({ name: x.name, value: x.value })),
    removeAttribute: (node, name) => (node as Element).removeAttribute(name),
    setAttribute: (node, name, value) => (node as Element).setAttribute(name, value),
    remove: node => node.parentNode?.removeChild(node),
    unwrap: node => (node as Element).replaceWith(...Array.from(node.childNodes)),
}

/**
 * Rendered Markdown. The only renderer that uses [innerHTML]; see model/markdown.ts for the three
 * layers in front of it. Links open in the system browser, only http and https; nothing is loaded.
 */
@Component({
    selector: 'blocks-markdown-view',
    templateUrl: './markdownView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksMarkdownViewComponent implements OnChanges {
    @Input() text = ''

    html = ''
    cut = false
    failed = false

    constructor (
        private sanitizer: DomSanitizer,
        private platform: PlatformService,
    ) { }

    ngOnChanges (): void {
        this.cut = this.text.length > MAX_MARKDOWN_CHARS
        this.failed = false
        try {
            const rendered = renderMarkdown(this.text)
            // DOMParser makes an inert document: no scripts run, nothing is fetched
            const document = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${rendered}</body></html>`, 'text/html')
            this.cut = sanitizeTree<Node>(document.body, DOM_ADAPTER) || this.cut
            this.html = this.sanitizer.sanitize(SecurityContext.HTML, document.body.innerHTML) ?? ''
        } catch (error) {
            console.warn('Command blocks: could not render Markdown:', error instanceof Error ? error.message : 'error')
            this.html = ''
            this.failed = true
        }
    }

    /** Clicks on links never navigate the window: http and https go to the system browser, the rest does nothing */
    onClick (event: MouseEvent): void {
        const link = (event.target as Element|null)?.closest('a')
        if (!link) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.type !== 'click' && event.button !== 1) {
            return
        }
        const url = safeHttpUrl(link.getAttribute('href'))
        if (url) {
            this.platform.openExternal(url)
        }
    }
}
