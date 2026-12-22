import { createOnboardingApiClient } from './apiClient.js'
import { ONBOARDING_UI_MANIFEST_META, PURPOSE_CARDS } from './constants.js'
import {
  renderApplying,
  renderCancelled,
  renderComponentSelection,
  renderCompleted,
  renderEntryAndDetection,
  renderErrorBanner,
  renderFailed,
  renderPlanReview,
  renderPurposeSelection,
  renderRecoveryPrompt,
  renderStepper,
  renderTargetAndPath,
} from './views.js'

const $ = sel => document.querySelector(sel)
const appRoot = $('#onboarding-app')
const stepperHost = $('#stepper-host')
const errorHost = $('#error-host')
const statusEl = $('#launcher-status')
const api = createOnboardingApiClient()

const model = {
  screen: 'entry',
  detection: null,
  resumeInfo: null,
  selectedPurpose: 'research',
  selectedCombination: 'cli-plus-ui',
  selectedEngines: ['unidataengine', 'uniflowengine'],
  selectedFrontends: [],
  installPath: '',
  pathValidation: null,
  bundlePathInput: '',
  stagedBundle: null,
  remoteId: 'remote-1',
  remoteUrl: '',
  verifiedRemote: null,
  plan: null,
  confirmChecked: true,
  existingAckChecked: true,
  completedSteps: [],
  activeStep: null,
  writesPerformed: false,
  applyResult: null,
  errorInfo: null,
  resumedMode: false,
  handoffUrls: {
    managementUi: '',
    workbench: '',
  },
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text
}

function setError(err) {
  if (!err) {
    model.errorInfo = null
    return
  }
  model.errorInfo = {
    code: err.code || 'INVALID_ONBOARDING_INPUT',
    title: err.details?.title || err.code || '错误',
    message: err.message || '操作失败',
    recoverySteps: err.details?.recoverySteps || (err.details?.recoveryHint ? [err.details.recoveryHint] : []),
    cliFallback: err.details?.cliFallback || './unigateway quickstart --cli',
  }
}

function render() {
  stepperHost.innerHTML = renderStepper(model.screen)
  errorHost.innerHTML = model.screen === 'failed' ? '' : renderErrorBanner(model.errorInfo)

  let html = ''
  switch (model.screen) {
    case 'entry':
    case 'detecting':
      html = renderEntryAndDetection(model)
      break
    case 'recovery-prompt':
      html = renderRecoveryPrompt(model)
      break
    case 'purpose-selection':
      html = renderPurposeSelection(model)
      break
    case 'component-selection':
      html = renderComponentSelection(model)
      break
    case 'target-and-path':
      html = renderTargetAndPath(model)
      break
    case 'plan-review':
    case 'confirming':
      html = renderPlanReview(model)
      break
    case 'applying':
    case 'verifying-first-result':
      html = renderApplying(model)
      break
    case 'completed':
      html = renderCompleted(model)
      break
    case 'cancelled':
      html = renderCancelled(model)
      break
    case 'failed':
      html = renderFailed(model)
      break
    default:
      html = renderEntryAndDetection(model)
  }
  appRoot.innerHTML = html
}

async function runDetect() {
  setStatus('正在只读检测本机环境…')
  const det = await api.detect({
    stateDir: model.installPath || undefined,
    bundlePath: model.bundlePathInput || undefined,
  })
  model.detection = det
  if (!model.installPath) model.installPath = det.stateDir
  if (det.bundlePath && !model.bundlePathInput) model.bundlePathInput = det.bundlePath
  setStatus(`已连接本机引导服务 · v${ONBOARDING_UI_MANIFEST_META.version}`)
  return det
}

function syncEnginesFromPurpose(purposeId) {
  const card = PURPOSE_CARDS.find(c => c.id === purposeId)
  if (card) model.selectedEngines = [...card.engines]
}

async function handleBeginSetup() {
  setError(null)
  const det = model.detection || (await runDetect())
  if (det.checkpoint || det.checkpointError) {
    const res = await api.getResumeInfo({ stateDir: det.stateDir })
    model.resumeInfo = res
    model.screen = 'recovery-prompt'
    render()
    return
  }
  if (det.snapshot?.existingGatewayRunning || (det.snapshot?.installedComponentIds?.length ?? 0) > 0) {
    model.selectedPurpose = 'attach-existing'
    model.selectedEngines = []
  } else {
    model.selectedPurpose = 'research'
    syncEnginesFromPurpose('research')
  }
  model.screen = 'purpose-selection'
  render()
}

async function handlePreviewPlan() {
  setError(null)
  const pathInput = $('#install-path-input')?.value?.trim() ?? model.installPath
  model.installPath = pathInput
  const check = await api.validatePath(pathInput)
  model.pathValidation = check
  if (!check.valid) {
    setError({ code: check.code, message: check.message, details: check.details })
    render()
    return
  }

  let journey = 'fresh-install'
  let profile = model.selectedPurpose
  if (model.selectedPurpose === 'attach-existing') {
    journey = 'attach-existing'
    profile = 'custom'
  } else if (model.selectedPurpose === 'remote-attach') {
    journey = 'remote-attach'
    profile = 'custom'
  } else if (
    model.detection?.snapshot?.existingGatewayRunning ||
    (model.detection?.snapshot?.installedComponentIds?.length ?? 0) > 0
  ) {
    journey = 'add-component'
  }

  const res = await api.buildPlan({
    journey,
    profile,
    combination: model.selectedCombination,
    engines: model.selectedCombination === 'skip-for-now' ? [] : model.selectedEngines,
    frontends: model.selectedCombination === 'skip-for-now' ? [] : model.selectedFrontends,
    installPath: pathInput,
    bundlePath: model.bundlePathInput || undefined,
    stagedBundleId: model.stagedBundle?.stagedBundleId,
    remoteTarget:
      model.selectedPurpose === 'remote-attach'
        ? { remoteId: model.remoteId || 'remote-1', endpointUrl: model.remoteUrl }
        : undefined,
  })
  model.plan = res.plan
  model.detection = res.detection ?? model.detection
  model.resumedMode = false
  model.confirmChecked = false
  model.existingAckChecked = !res.plan.requiresExistingStateAck
  model.screen = 'plan-review'
  render()
}

async function handleConfirmApply() {
  setError(null)
  const plan = model.plan
  if (!plan) return

  const confirmBox = $('#confirm-plan-check')
  const existingBox = $('#confirm-existing-check')
  model.confirmChecked = confirmBox ? confirmBox.checked : model.confirmChecked
  model.existingAckChecked = existingBox ? existingBox.checked : model.existingAckChecked

  model.screen = 'applying'
  model.completedSteps = []
  model.activeStep = 'verify-source'
  render()

  try {
    const res = await api.applyPlan({
      planId: plan.planId,
      planDigest: plan.planDigest,
      confirmed: model.confirmChecked,
      acceptedInstallPath: plan.installPath,
      acceptedPermissions: plan.requiredPermissions,
      acknowledgedExistingState: plan.requiresExistingStateAck ? model.existingAckChecked : true,
      resumed: model.resumedMode,
      stagedBundleId: model.stagedBundle?.stagedBundleId,
      bundlePath: model.bundlePathInput || undefined,
    })
    model.writesPerformed = Boolean(res.writesPerformed)
    model.completedSteps = res.executedSteps ?? []
    model.activeStep = null
    model.applyResult = res
    model.screen = 'completed'
    render()
  } catch (err) {
    if (err.code === 'MISSING_CONFIRMATION') {
      model.screen = 'plan-review'
      setError(err)
      render()
      return
    }
    model.writesPerformed = Boolean(err.details?.writesPerformed)
    setError(err)
    model.screen = 'failed'
    render()
  }
}

async function dispatch(action) {
  try {
    if (action === 'refresh-detect' || action === 'retry-detect') {
      setError(null)
      await runDetect()
      model.screen = 'entry'
      render()
      return
    }
    if (action === 'begin-setup') {
      await handleBeginSetup()
      return
    }
    if (action === 'choose-resume') {
      setError(null)
      const info = model.resumeInfo ?? (await api.getResumeInfo({ stateDir: model.installPath }))
      model.plan = info.plan
      model.resumedMode = true
      model.confirmChecked = true
      model.existingAckChecked = true
      model.screen = 'plan-review'
      render()
      return
    }
    if (action === 'choose-fresh-isolated') {
      setError(null)
      model.installPath = `${model.detection?.stateDir || '~/.union/console'}-isolated`
      model.resumedMode = false
      model.screen = 'purpose-selection'
      render()
      return
    }
    if (action === 'trigger-bundle-upload') {
      $('#bundle-file-input')?.click()
      return
    }
    if (action === 'import-bundle-path') {
      setError(null)
      const pathVal = $('#bundle-path-input')?.value?.trim() || ''
      model.bundlePathInput = pathVal
      const res = await api.importBundlePath(pathVal)
      model.stagedBundle = res
      await runDetect()
      render()
      return
    }
    if (action === 'probe-remote') {
      setError(null)
      model.remoteId = $('#remote-id-input')?.value?.trim() || 'remote-1'
      model.remoteUrl = $('#remote-url-input')?.value?.trim() || ''
      const res = await api.probeRemote({ remoteId: model.remoteId, endpointUrl: model.remoteUrl })
      model.verifiedRemote = res.remoteTarget
      render()
      return
    }
    if (action === 'next-purpose') {
      setError(null)
      if (model.selectedPurpose === 'remote-attach') {
        model.remoteId = $('#remote-id-input')?.value?.trim() || model.remoteId || 'remote-1'
        model.remoteUrl = $('#remote-url-input')?.value?.trim() || model.remoteUrl
        if (!model.verifiedRemote) {
          const res = await api.probeRemote({ remoteId: model.remoteId, endpointUrl: model.remoteUrl })
          model.verifiedRemote = res.remoteTarget
        }
      }
      model.screen = 'component-selection'
      render()
      return
    }
    if (action === 'next-components') {
      setError(null)
      model.screen = 'target-and-path'
      render()
      return
    }
    if (action === 'validate-path') {
      setError(null)
      const pathInput = $('#install-path-input')?.value?.trim() ?? ''
      model.installPath = pathInput
      const res = await api.validatePath(pathInput)
      model.pathValidation = res
      if (!res.valid) setError({ code: res.code, message: res.message, details: res.details })
      render()
      return
    }
    if (action === 'preview-plan') {
      await handlePreviewPlan()
      return
    }
    if (action === 'confirm-apply') {
      await handleConfirmApply()
      return
    }
    if (action === 'cancel') {
      setError(null)
      await api.cancelOnboarding({ planId: model.plan?.planId })
      model.screen = 'cancelled'
      render()
      return
    }
    if (action === 'back') {
      setError(null)
      if (model.screen === 'purpose-selection') model.screen = 'entry'
      else if (model.screen === 'component-selection') model.screen = 'purpose-selection'
      else if (model.screen === 'target-and-path') model.screen = 'component-selection'
      else if (model.screen === 'plan-review' || model.screen === 'confirming') {
        model.screen = model.resumedMode ? 'recovery-prompt' : 'target-and-path'
      }
      render()
      return
    }
    if (action === 'back-from-error') {
      setError(null)
      model.screen = 'component-selection'
      render()
      return
    }
    if (action === 'handoff-ui') {
      setError(null)
      const res = await api.handoffManagementUi()
      model.handoffUrls.managementUi = res.url
      render()
      window.open(res.url, '_blank', 'noopener,noreferrer')
      return
    }
    if (action === 'handoff-workbench') {
      setError(null)
      const res = await api.handoffWorkbench()
      model.handoffUrls.workbench = res.url
      render()
      window.open(res.url, '_blank', 'noopener,noreferrer')
      return
    }
    if (action === 'close-launcher') {
      await api.closeLauncher()
      setStatus('引导窗口可安全关闭（后台服务继续运行）')
    }
  } catch (err) {
    setError(err)
    render()
  }
}

document.addEventListener('click', event => {
  const btn = event.target.closest('[data-action]')
  if (!btn) return
  void dispatch(btn.dataset.action)
})

document.addEventListener('change', event => {
  const t = event.target
  if (t.name === 'purpose') {
    model.selectedPurpose = t.value
    syncEnginesFromPurpose(t.value)
    render()
    return
  }
  if (t.name === 'combination') {
    model.selectedCombination = t.value
    render()
    return
  }
  if (t.name === 'engine') {
    const checked = [...document.querySelectorAll('input[name="engine"]:checked')].map(el => el.value)
    model.selectedEngines = checked
    render()
    return
  }
  if (t.name === 'frontend') {
    model.selectedFrontends = [...document.querySelectorAll('input[name="frontend"]:checked')].map(el => el.value)
    render()
    return
  }
  if (t.id === 'confirm-plan-check') {
    model.confirmChecked = t.checked
    return
  }
  if (t.id === 'confirm-existing-check') {
    model.existingAckChecked = t.checked
    return
  }
  if (t.id === 'bundle-file-input' && t.files?.length) {
    const file = t.files[0]
    setError(null)
    api
      .uploadBundleBytes(file)
      .then(async res => {
        model.stagedBundle = res
        await runDetect()
        render()
      })
      .catch(err => {
        setError(err)
        render()
      })
  }
})

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && model.screen !== 'applying' && model.screen !== 'completed' && model.screen !== 'cancelled') {
    void dispatch('cancel')
  }
})

async function boot() {
  try {
    if (location.hash && location.hash.length > 1) {
      const nonce = location.hash.slice(1)
      history.replaceState(null, '', location.pathname + location.search)
      await api.exchangeNonce(nonce)
    }
    await runDetect()
    render()
  } catch (err) {
    setError(err)
    model.screen = 'failed'
    render()
  }
}

void boot()
