import { ConfigPreset } from './types';

export const CONFIG_PRESETS: ConfigPreset[] = [
  {
    id: 'typescript-pro',
    label: 'TypeScript & JavaScript Professional',
    description: 'Format on save, auto-imports, inlay hints, and strict typing suggestions.',
    settings: {
      'editor.formatOnSave': true,
      'editor.codeActionsOnSave': {
        'source.organizeImports': 'explicit',
        'source.fixAll': 'explicit',
      },
      'typescript.suggest.completeFunctionCalls': true,
      'typescript.inlayHints.parameterNames.enabled': 'all',
      'typescript.inlayHints.variableTypes.enabled': true,
      'typescript.inlayHints.functionLikeReturnTypes.enabled': true,
      'javascript.inlayHints.parameterNames.enabled': 'all',
      'editor.suggestSelection': 'first',
    },
    recommendedExtensions: [
      'dbaeumer.vscode-eslint',
      'esbenp.prettier-vscode',
    ],
  },
  {
    id: 'minimal-focus',
    label: 'Minimalist & Zen Focus',
    description: 'Clean distraction-free interface with compact UI and smooth scrolling.',
    settings: {
      'editor.minimap.enabled': false,
      'workbench.activityBar.location': 'top',
      'editor.lineNumbers': 'relative',
      'editor.glyphMargin': false,
      'editor.folding': true,
      'editor.smoothScrolling': true,
      'workbench.editor.showTabs': 'single',
    },
  },
  {
    id: 'observability-debugging',
    label: 'High Observability & Debugging',
    description: 'Expanded terminal scrollback, inline debug values, and detailed Git blame & lens.',
    settings: {
      'terminal.integrated.scrollback': 10000,
      'debug.inlineValues': 'on',
      'debug.showBreakpointsInOverviewRuler': true,
      'editor.renderWhitespace': 'selection',
      'editor.renderControlCharacters': true,
      'git.autofetch': true,
      'git.confirmSync': false,
    },
    recommendedExtensions: [
      'eamodio.gitlens',
    ],
  },
  {
    id: 'ai-companion-optimized',
    label: 'AI & MCP Agent Companion Ready',
    description: 'Optimized auto-formatting, bracket pairs, word wrap, and relaxed diff decorations.',
    settings: {
      'editor.bracketPairColorization.enabled': true,
      'editor.guides.bracketPairs': true,
      'editor.wordWrap': 'on',
      'editor.formatOnPaste': true,
      'diffEditor.ignoreTrimWhitespace': false,
      'files.autoSave': 'onFocusChange',
    },
  },
];
