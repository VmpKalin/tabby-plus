import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { PaneDescription, TokenLike, collectLeaves, describeLeaf, describeToken, setPaneCommand } from '../model/tokens'
import { SavedWorkspace, normalizeName } from '../model/workspaces'

interface PaneRow {
    index: number
    description: PaneDescription
    command: string
}

interface TabRow {
    title: string
    panes: PaneRow[]
}

/** @hidden */
@Component({
    templateUrl: './editWorkspaceModal.component.pug',
})
export class EditWorkspaceModalComponent {
    @Input() workspace: SavedWorkspace
    /** Names of the other workspaces */
    @Input() takenNames: string[] = []

    name = ''
    tabs: TabRow[] = []

    constructor (private modalInstance: NgbActiveModal) { }

    ngOnInit (): void {
        this.name = this.workspace.name
        this.tabs = this.workspace.tabs.map(token => ({
            title: describeToken(token).title,
            panes: collectLeaves(token)
                .map((leaf, index) => ({ leaf, index }))
                .filter((x): x is { leaf: TokenLike, index: number } => !!x.leaf)
                .map(({ leaf, index }) => {
                    const description = describeLeaf(leaf)
                    return { index, description, command: description.command ?? '' }
                }),
        }))
    }

    get nameError (): 'empty'|'taken'|null {
        const name = normalizeName(this.name)
        if (!name) {
            return 'empty'
        }
        if (this.takenNames.some(x => x.toLocaleLowerCase() === name.toLocaleLowerCase())) {
            return 'taken'
        }
        return null
    }

    save (): void {
        if (this.nameError) {
            return
        }
        const result: SavedWorkspace = {
            ...this.workspace,
            name: normalizeName(this.name),
            tabs: this.workspace.tabs.map((token, tabIndex) => {
                let edited = token
                for (const pane of this.tabs[tabIndex].panes) {
                    if (pane.description.acceptsCommand) {
                        edited = setPaneCommand(edited, pane.index, pane.command)
                    }
                }
                return edited
            }),
        }
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }
}
