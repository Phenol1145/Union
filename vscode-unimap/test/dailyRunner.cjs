// VS Code extension test entry. The driver copies this into its disposable profile.
const fs = require('node:fs')
const path = require('node:path')
const file = name => path.join(__dirname, name)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

exports.run = async () => {
    const vscode = require('vscode')
    const extension = vscode.extensions.getExtension('union.unimap')
    const url = vscode.workspace.getConfiguration('unimap').get('serverUrl')
    if (!extension || extension.extensionPath !== process.env.UNION_TEST_EXTENSION ||
        vscode.workspace.workspaceFolders?.length || url !== process.env.UNI_SERVER_URL ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) {
        throw Error('Unexpected test environment')
    }

    const target = key => vscode.Uri.file(file(key + (key === 'H' ? '/note.olook' : '/note.um')))
    const run = (...args) => vscode.commands.executeCommand(...args)
    const commands = new Map([
        ['toolbar', 'unimap.toolbar.focus'],
        ['shelf', 'unimap.bottomShelf.focus'],
        ['text', 'unimap.openAsText'],
        ['types', 'unimap.editNodeTypes'],
        ['close', 'workbench.action.closeActiveEditor'],
        ['focus', 'workbench.action.focusActiveEditorGroup'],
    ])

    function range(doc, original) {
        const start = doc.getText().indexOf(original)
        if (start < 0) throw Error('Expected text missing')
        return new vscode.Range(doc.positionAt(start), doc.positionAt(start + original.length))
    }

    async function act(action) {
        if (/^[A-H]$/.test(action)) {
            await run('vscode.openWith', target(action), 'unimap.editor', { preview: false })
        } else if (action === 'vault') {
            const uri = vscode.Uri.parse('unimap-vault:/UniMap/temporary.um')
            await run('vscode.openWith', uri, 'unimap.editor', { preview: false })
        } else if (commands.has(action)) {
            await run(commands.get(action))
        } else if (action === 'otherSave') {
            const doc = await vscode.workspace.openTextDocument(target('F'))
            const edit = new vscode.WorkspaceEdit()
            edit.replace(doc.uri, range(doc, 'BranchF'), 'OtherVersion')
            if (!await vscode.workspace.applyEdit(edit) || !await doc.save()) throw Error('Other save failed')
        } else if (action === 'editText') {
            const editor = vscode.window.activeTextEditor
            if (editor?.document.uri.fsPath !== target('A').fsPath) throw Error('Incorrect editor')
            const span = range(editor.document, 'SavedNow')
            if (!await editor.edit(b => b.replace(span, 'FromText'))) throw Error('Text edit failed')
        } else if (action !== 'state') {
            throw Error('Unexpected action')
        }

        const tab = vscode.window.tabGroups.activeTabGroup.activeTab
        const editor = vscode.window.activeTextEditor
        return {
            tab: tab?.input?.viewType || tab?.input?.constructor?.name,
            uri: tab?.input?.uri?.fsPath?.split('/').slice(-2).join('/'),
            dirty: tab?.isDirty,
            text: editor?.document?.getText().includes('SavedNow') ?? false,
        }
    }

    await extension.activate()
    fs.writeFileSync(file('ready'), vscode.version)
    for (let i = 1; i <= 90; i++) {
        let wait = 0
        while (!fs.existsSync(file('cmd-' + i))) {
            if (fs.existsSync(file('done'))) return
            if (++wait > 3000) throw Error('Test driver timed out')
            await pause(20)
        }
        let result
        try {
            result = await act(fs.readFileSync(file('cmd-' + i), 'utf8'))
        } catch (error) {
            result = { error: error.message }
        }
        fs.writeFileSync(file('reply'), JSON.stringify(result))
        fs.renameSync(file('reply'), file('reply-' + i))
    }
    throw Error('Exceeded test command budget')
}
