/** HTTP responses as `curl -i`, `curl -v`, HTTPie and `wget -S` print them: status line, headers, body. */

export interface HttpHeader {
    name: string
    value: string
}

export type HttpBodyKind = 'json'|'markdown'|'text'

export interface HttpResponse {
    statusLine: string
    version: string
    status: number
    reason: string
    headers: HttpHeader[]
    body: string
    contentType: string|null
    /** How the viewer shows the body. HTML and XML are text: nothing from the response is rendered. */
    bodyKind: HttpBodyKind
}

const STATUS = /^(< |  )?(HTTP\/\d(?:\.\d)?) (\d{3})(?: (.*))?$/
const HEADER = /^([!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}):[ \t]?(.*)$/
/** curl -v's progress lines; their form is so particular that they are dropped anywhere */
const CURL_DATA = /^[{}] \[\d+ bytes data\]\s*$/
/** curl -v's messages, by their first words: in a text body `* item` may just as well be a list */
const CURL_MESSAGE = /^\* (Connection|Closing|Close|Connected|Trying|Issue another|Ignoring|Re-using|Reusing|Found bundle|Mark bundle|Host|IPv[46]|Curl_|TLS|TLSv|SSL|ALPN|Server|Request completely|upload completely|We are completely|Please rewind|Rewind|Clear auth|Switched|Leftovers|Excess|shutting down|old SSL|Could not|\[HTTP)/i
const CURL_REQUEST = /^> [A-Z]+ \S+ HTTP\//
/** Printed right after a body without a newline at its end */
const GLUED_MESSAGE = /\* (Connection #\d+ to host \S{1,255}(?: port \d+)? left intact|Closing connection(?: #?\d+)?)\s*$/

/** A group of a match, '' when it did not take part */
function group (match: RegExpExecArray, index: number): string {
    return (match[index] as string|undefined) ?? ''
}

function stripPrefix (line: string, prefix: string): string {
    const text = line.replace(/\r$/, '')
    return prefix && text.startsWith(prefix) ? text.substring(prefix.length) : text
}

/** Index of the first status line, or -1 */
export function findStatusLine (lines: string[], limit = 200): number {
    for (let i = 0; i < Math.min(lines.length, limit); i++) {
        const match = STATUS.exec(lines[i].substring(0, 300).replace(/\r$/, ''))
        if (match && HEADER.test(stripPrefix((lines[i + 1] as string|undefined) ?? '', group(match, 1)))) {
            return i
        }
    }
    return -1
}

export function bodyKindOf (contentType: string|null, body: string): HttpBodyKind {
    const type = (contentType ?? '').split(';')[0].trim().toLowerCase()
    if (type === 'application/json' || type.endsWith('+json') || type === 'application/x-ndjson') {
        return 'json'
    }
    if (type === 'text/markdown' || type === 'text/x-markdown') {
        return 'markdown'
    }
    if (!type && /^\s*[{[]/.test(body)) {
        return 'json'
    }
    return 'text'
}

/**
 * A body out of `curl -v` without curl's own lines. Those stand before and after the body, so only
 * the ends are cleaned: `{`, `}`, `> quote` and `* item` inside belong to the body.
 */
function cleanVerboseBody (lines: string[], contentType: string|null): string[] {
    const body = lines.filter(x => !CURL_DATA.test(x))
    const type = (contentType ?? 'text/plain').split(';')[0].trim().toLowerCase()
    // A star line can only be curl's in JSON or HTML; in text it has to read like one of curl's messages
    const text = type === 'text/plain' || type === 'text/markdown' || type === 'text/x-markdown'
    const message = (line: string) => text ? CURL_MESSAGE.test(line) : line.startsWith('* ')
    let start = 0
    let end = body.length
    while (start < end && message(body[start])) {
        start++
    }
    // The request of the next round after a redirect: `> GET / HTTP/1.1`, its headers, `>`
    let request = end
    for (let i = end - 1; i >= start && (/^>( |$)/.test(body[i]) || message(body[i])); i--) {
        if (CURL_REQUEST.test(body[i])) {
            request = i
        }
    }
    end = request
    while (end > start && (message(body[end - 1]) || !body[end - 1].trim())) {
        end--
    }
    const result = body.slice(start, end)
    if (result.length) {
        result[result.length - 1] = result[result.length - 1].replace(GLUED_MESSAGE, '')
    }
    return result
}

/**
 * The responses in the text - several when redirects were followed (`curl -iL`). Returns an empty
 * list when there is no status line followed by a header.
 */
export function splitHttp (text: string): HttpResponse[] {
    const lines = text.split('\n')
    const responses: HttpResponse[] = []
    let i = findStatusLine(lines)
    if (i === -1) {
        return []
    }
    const verbose = lines.slice(0, i + 1).some(x => x.startsWith('< HTTP/'))
    while (i < lines.length) {
        const status = STATUS.exec(lines[i].replace(/\r$/, ''))
        if (!status) {
            break
        }
        const prefix = group(status, 1)
        const response: HttpResponse = {
            statusLine: stripPrefix(lines[i], prefix),
            version: status[2],
            status: Number(status[3]),
            reason: group(status, 4),
            headers: [],
            body: '',
            contentType: null,
            bodyKind: 'text',
        }
        i++
        while (i < lines.length) {
            const header = HEADER.exec(stripPrefix(lines[i], prefix))
            if (!header || prefix && !lines[i].startsWith(prefix)) {
                break
            }
            response.headers.push({ name: header[1], value: header[2].trim() })
            i++
        }
        // The blank line after the headers (`< ` for curl -v)
        if (i < lines.length && !stripPrefix(lines[i], prefix.trimEnd()).trim()) {
            i++
        }
        let body: string[] = []
        while (i < lines.length) {
            const line = lines[i]
            const next = STATUS.exec(line.replace(/\r$/, ''))
            if (next && group(next, 1) === prefix && (prefix === '< ' || body.length === 0 || !body[body.length - 1].trim())) {
                break
            }
            if (!(prefix === '  ' && line.startsWith('  '))) {
                body.push(line.replace(/\r$/, ''))
            }
            i++
        }
        response.contentType = response.headers.find(x => x.name.toLowerCase() === 'content-type')?.value ?? null
        if (verbose) {
            body = cleanVerboseBody(body, response.contentType)
        }
        while (body.length && !body[body.length - 1].trim()) {
            body.pop()
        }
        response.body = body.join('\n')
        response.bodyKind = bodyKindOf(response.contentType, response.body)
        responses.push(response)
    }
    return responses
}
