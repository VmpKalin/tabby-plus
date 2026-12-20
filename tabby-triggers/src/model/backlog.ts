// What to do when output arrives faster than it can be examined. Pure module.

export interface ScanPlan {
    /** First line to examine */
    from: number
    /** Lines given up on */
    skipped: number
}

/**
 * Lines `start` (inclusive) to `end` (exclusive) are waiting. Falling behind by more than
 * `maxBacklog` lines means output is flooding (`yes`, a big log): the old lines are dropped and
 * only the newest `tail` are examined, instead of queueing without bound and catching up
 * long after anyone cares.
 *
 * @param lost the place that was reached last time has scrolled out of the buffer
 */
export function planScan (start: number, end: number, maxBacklog: number, tail: number, lost = false): ScanPlan {
    if (start >= end) {
        return { from: end, skipped: 0 }
    }
    const pending = end - start
    if (!lost && pending <= maxBacklog) {
        return { from: start, skipped: 0 }
    }
    const from = Math.max(start, end - Math.max(0, Math.min(tail, maxBacklog)))
    return { from, skipped: from - start }
}
