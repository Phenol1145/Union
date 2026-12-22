import UniChemPanel from './UniChemPanel.vue'
import UniDesignPanel from './UniDesignPanel.vue'
import UniKeysPanel from './UniKeysPanel.vue'
import UniOfficePanel from './UniOfficePanel.vue'

export { UniKeysPanel, UniOfficePanel, UniDesignPanel, UniChemPanel }

export const EDITORS_PANEL_COMPONENTS = Object.freeze({
  unikeys: UniKeysPanel,
  unioffice: UniOfficePanel,
  unidesign: UniDesignPanel,
  unichem: UniChemPanel,
} as const)
