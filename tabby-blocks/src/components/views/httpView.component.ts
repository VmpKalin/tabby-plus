import { Component, Input, OnChanges } from '@angular/core'

import { HttpResponse, splitHttp } from '../../model/http'

/** Responses, and headers of one response, put on the page at once */
const PAGE_RESPONSES = 20
const MAX_HEADERS = 200

/**
 * Status line, headers as a table, and the body by its content type. HTML and XML stay text.
 * Only the last response starts open: a body is parsed and rendered when it is opened, so one action
 * never costs more than one body.
 */
@Component({
    selector: 'blocks-http-view',
    templateUrl: './httpView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksHttpViewComponent implements OnChanges {
    @Input() text = ''

    responses: HttpResponse[] = []
    shown = PAGE_RESPONSES
    maxHeaders = MAX_HEADERS
    open = new Set<HttpResponse>()

    ngOnChanges (): void {
        this.responses = splitHttp(this.text)
        this.shown = PAGE_RESPONSES
        // The answer after the redirects, or the last one on the page
        this.open = new Set(this.responses.slice(0, PAGE_RESPONSES).slice(-1))
    }

    toggle (response: HttpResponse): void {
        if (!this.open.delete(response)) {
            this.open.add(response)
        }
    }

    showMore (): void {
        this.shown += PAGE_RESPONSES
    }

    statusClass (response: HttpResponse): string {
        return `status-${Math.floor(response.status / 100)}`
    }
}
