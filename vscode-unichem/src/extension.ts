import * as vscode from 'vscode'
import { STRUCTURE_EDITOR_VIEW_TYPE, UniChemCustomEditorProvider } from './customEditor'
import { UniChemExplorerProvider } from './explorerView'
import { disposeChemGateway } from './gateway'
import { exportStructureToFile, UniChemWorkbenchPanel } from './viewerPanel'
import type { ChemFileFormat } from './types'

let workbenchPanel: UniChemWorkbenchPanel | null = null

export function activate(context: vscode.ExtensionContext): void {
    const explorer = new UniChemExplorerProvider()
    const workbench = new UniChemWorkbenchPanel()
    const customEditor = new UniChemCustomEditorProvider()
    workbenchPanel = workbench

    context.subscriptions.push(
        workbench,
        vscode.window.registerTreeDataProvider('unichem.explorer', explorer),
        vscode.window.registerCustomEditorProvider(STRUCTURE_EDITOR_VIEW_TYPE, customEditor, {
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false,
        }),
    )

    context.subscriptions.push(
        vscode.commands.registerCommand('unichem.openWorkbench', async (sampleId?: string) => {
            await workbench.openSample(typeof sampleId === 'string' && sampleId ? sampleId : 'srtio3')
        }),
        vscode.commands.registerCommand('unichem.openSample', async (sampleId?: string) => {
            let targetId = typeof sampleId === 'string' && sampleId ? sampleId : ''
            if (!targetId) {
                const samples = explorer.getSamples()
                const picked = await vscode.window.showQuickPick(
                    samples.map((s) => ({
                        label: s.name,
                        description: `${s.formula} · ${s.spaceGroup}`,
                        detail: s.description,
                        id: s.id,
                    })),
                    { placeHolder: '选择内置经典晶体样例' },
                )
                if (!picked) return
                targetId = picked.id
            }
            await workbench.openSample(targetId)
        }),
        vscode.commands.registerCommand('unichem.openFile', async () => {
            const picked = await vscode.window.showOpenDialog({
                canSelectMany: false,
                openLabel: '使用 UniChem 3D 打开',
                filters: {
                    'Crystal Structures': ['cif', 'vasp', 'xyz'],
                    'All Files': ['*'],
                },
            })
            if (!picked || picked.length === 0) return
            const uri = picked[0]
            try {
                await vscode.commands.executeCommand('vscode.openWith', uri, STRUCTURE_EDITOR_VIEW_TYPE)
            } catch {
                await workbench.openLocalFile(uri)
            }
        }),
        vscode.commands.registerCommand('unichem.exportStructure', async () => {
            const fromEditor = customEditor.getActiveStructure()
            const structure = fromEditor?.structure ?? workbench.getCurrentStructure()
            const fileName = fromEditor?.fileName ?? workbench.getCurrentFileName()
            if (!structure) {
                void vscode.window.showWarningMessage('UniChem：当前没有已打开的晶体结构可导出。')
                return
            }
            const picked = await vscode.window.showQuickPick(
                [
                    { label: 'CIF (.cif)', description: 'Crystallographic Information File', format: 'cif' as ChemFileFormat },
                    { label: 'POSCAR (.vasp)', description: 'VASP POSCAR / CONTCAR', format: 'poscar' as ChemFileFormat },
                    { label: 'XYZ (.xyz)', description: 'Cartesian XYZ coordinates', format: 'xyz' as ChemFileFormat },
                ],
                { placeHolder: '选择目标导出格式' },
            )
            if (!picked) return
            try {
                await exportStructureToFile(structure, picked.format, fileName)
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`UniChem 导出失败：${message}`)
            }
        }),
        vscode.commands.registerCommand('unichem.refresh', async () => {
            await explorer.refresh()
        }),
    )

    void explorer.refresh()
}

export function deactivate(): void {
    workbenchPanel?.dispose()
    workbenchPanel = null
    disposeChemGateway()
}
