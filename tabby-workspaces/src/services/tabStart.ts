import { BaseTabComponent, SplitTabComponent } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

/** Normally well under a second; the limit only matters when the user clicks away meanwhile */
const START_TIMEOUT = 3000

/**
 * Resolves once the terminals of a freshly added, currently selected tab have started.
 *
 * A terminal only creates its frontend - and with it its shell or connection - the first
 * time its tab is focused, so a tab that is opened and immediately left for another one
 * would sit there without running anything until it is visited. Callers that open several
 * tabs at once (or want one running in the background) keep each selected until this resolves.
 */
export async function waitUntilStarted (tab: BaseTabComponent): Promise<void> {
    if (tab instanceof SplitTabComponent) {
        // Panes of a restored split tab are created asynchronously
        await tab.initialized$.toPromise()
    }
    const panes = tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]
    const pending = panes
        .filter((x): x is BaseTerminalTabComponent<any> => x instanceof BaseTerminalTabComponent)
        .filter(x => !x.frontendIsReady)
        // completes when the frontend is ready, and also when the pane is closed
        .map(x => x.frontendReady$.toPromise())
    await Promise.race([
        Promise.all(pending),
        new Promise(resolve => setTimeout(resolve, START_TIMEOUT)),
    ])
}
