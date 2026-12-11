import { WrapflowApp, subscribe } from '/_wrapflow/client.mjs'

const $ = (id) => document.getElementById(id)

const MAX_BYTES = 10 * 1024 * 1024
const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/webp'])

const SAMPLE_RECIPE = {
  id: '__sample_cardamom_buns__',
  isSample: true,
  title: 'Swedish Cardamom Buns',
  cuisine: 'Baking',
  servings: 12,
  prep_minutes: 35,
  cook_minutes: 14,
  ingredients: [
    '250 ml whole milk, lukewarm',
    '100 g unsalted butter, softened',
    '75 g caster sugar',
    '1 1/2 tsp freshly ground cardamom pods',
    '7 g instant dry yeast',
    '500 g bread flour',
    '1/2 tsp fine sea salt',
    '1 egg, beaten with 1 tbsp milk for glaze',
    '2 tbsp pearl sugar for topping',
  ].join('\n'),
  steps: [
    'Warm the milk to 37 C and whisk in the instant yeast and 1 tbsp sugar; rest 5 minutes until foamy.',
    'Combine flour, remaining sugar, 1 tsp ground cardamom, and salt in a bowl. Add the milk mixture and half the butter, then knead 8 minutes until smooth.',
    'Cover the dough and let rise in a warm spot for 45 minutes until doubled.',
    'Roll the dough into a 45 x 30 cm rectangle. Spread the remaining softened butter and cardamom across the surface, fold in thirds, slice into 12 strips, and twist into knots.',
    'Arrange on lined baking trays and proof 25 minutes while heating the oven to 220 C.',
    'Brush with egg glaze, scatter pearl sugar, and bake 14 minutes until deep golden brown.',
  ].join('\n'),
  source_note: 'Sample recipe — snap your own cookbook page or save this card to your cookbook.',
  is_public: false,
}

let client = null
let fileResource = null
let unsubMine = null
let unsubPublic = null

const state = {
  user: null,
  tab: 'mine',
  cuisine: 'ALL',
  search: '',
  myRows: [],
  publicRows: [],
  selectedId: SAMPLE_RECIPE.id,
  targetServings: SAMPLE_RECIPE.servings,
  checkedIngredients: new Set(),
  showSourcePhoto: false,
  selectedFile: null,
  selectedPreviewUrl: null,
  sampleCardDataUrl: null,
  editingId: null,
  pendingAction: null,
  blobUrls: new Map(),
  timers: [],
  busy: false,
  authStep: 'email',
  pendingEmail: '',
}

// Start public subscription immediately at module scope before awaits
unsubPublic = subscribe('public-recipes', { limit: 60 }, ({ items }) => {
  state.publicRows = items || []
  renderAll()
}, { onError: () => {} })

function recordIdOf(row) {
  return row?._wf_record_id || row?.id || null
}

function setBanner(text, { error = false } = {}) {
  const el = $('statusBanner')
  if (!text) {
    el.hidden = true
    el.textContent = ''
    el.classList.remove('is-error')
    return
  }
  el.hidden = false
  el.classList.toggle('is-error', error)
  el.textContent = text
}

function setBusy(next) {
  state.busy = next
  $('runScanBtn').disabled = next
  $('sampleScanBtn').disabled = next
  $('photoInput').disabled = next
  $('recipeSubmitBtn').disabled = next
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme
  $('themeToggle').textContent = theme === 'dark' ? 'Light' : 'Dark'
  try { localStorage.setItem('mise-theme', theme) } catch {}
}

function visibleRows() {
  const base = state.tab === 'mine' ? state.myRows : state.publicRows
  const rows = base.length > 0 ? base : (state.tab === 'mine' ? [SAMPLE_RECIPE] : [])
  const q = state.search.trim().toLowerCase()
  return rows.filter((row) => {
    if (state.cuisine !== 'ALL' && row.cuisine !== state.cuisine) return false
    if (!q) return true
    const hay = `${row.title || ''} ${row.ingredients || ''} ${row.source_note || ''} ${row.cuisine || ''}`.toLowerCase()
    return hay.includes(q)
  })
}

function findActiveRecipe() {
  const all = [...state.myRows, ...state.publicRows, SAMPLE_RECIPE]
  const found = all.find((r) => recordIdOf(r) === state.selectedId)
  if (found) return found
  const list = visibleRows()
  return list[0] || SAMPLE_RECIPE
}

function isOwnedByCurrentUser(row) {
  if (!row || row.isSample || !state.user) return false
  const id = recordIdOf(row)
  return state.myRows.some((r) => recordIdOf(r) === id)
}

function formatScaledNumber(value) {
  if (!Number.isFinite(value)) return ''
  const rounded = Math.round(value * 8) / 8
  const whole = Math.floor(rounded)
  const frac = rounded - whole
  const fracMap = { 0.125: '1/8', 0.25: '1/4', 0.375: '3/8', 0.5: '1/2', 0.625: '5/8', 0.75: '3/4', 0.875: '7/8' }
  if (Math.abs(frac) < 0.01) return String(whole)
  if (fracMap[frac]) return whole > 0 ? `${whole} ${fracMap[frac]}` : fracMap[frac]
  const fixed = Math.round(value * 10) / 10
  return String(fixed)
}

function scaleIngredientLine(line, factor) {
  if (Math.abs(factor - 1) < 0.001) return line
  const match = line.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(\s*[-–]\s*(\d+(?:\.\d+)?))?(.*)$/)
  if (!match) return line
  const parsePart = (str) => {
    const trimmed = str.trim()
    if (trimmed.includes(' ')) {
      const [w, f] = trimmed.split(/\s+/)
      const [num, den] = f.split('/').map(Number)
      return Number(w) + (den ? num / den : 0)
    }
    if (trimmed.includes('/')) {
      const [num, den] = trimmed.split('/').map(Number)
      return den ? num / den : Number(trimmed)
    }
    return Number(trimmed)
  }
  const start = parsePart(match[1]) * factor
  const end = match[3] ? parsePart(match[3]) * factor : null
  const scaled = end !== null
    ? `${formatScaledNumber(start)}–${formatScaledNumber(end)}`
    : formatScaledNumber(start)
  return `${scaled}${match[4]}`
}

function extractDurations(stepText) {
  const results = []
  const re = /(\d+)\s*(hours?|hrs?|hr|minutes?|mins?|min)\b/gi
  let m
  while ((m = re.exec(stepText)) !== null) {
    const num = Number(m[1])
    const unit = m[2].toLowerCase()
    if (!num || num > 720) continue
    const seconds = unit.startsWith('h') ? num * 3600 : num * 60
    const label = unit.startsWith('h') ? `${num} hr` : `${num} min`
    results.push({ label, seconds })
  }
  return results
}

function formatClock(totalSec) {
  const s = Math.max(0, Math.floor(totalSec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

function startTimer(label, seconds) {
  const id = crypto.randomUUID()
  state.timers.push({ id, label, remaining: seconds, running: true })
  renderTimers()
}

function renderTimers() {
  const tray = $('timerTray')
  if (state.timers.length === 0) {
    tray.hidden = true
    tray.replaceChildren()
    return
  }
  tray.hidden = false
  const frag = document.createDocumentFragment()
  for (const t of state.timers) {
    const chip = document.createElement('div')
    chip.className = `active-timer${t.remaining <= 0 ? ' is-done' : ''}`

    const lbl = document.createElement('span')
    lbl.textContent = t.label
    const clock = document.createElement('span')
    clock.className = 'active-timer-clock'
    clock.textContent = t.remaining <= 0 ? 'Done' : formatClock(t.remaining)

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'btn btn-ghost btn-sm'
    toggle.textContent = t.remaining <= 0 ? 'Clear' : (t.running ? 'Pause' : 'Resume')
    toggle.onclick = () => {
      if (t.remaining <= 0) {
        state.timers = state.timers.filter((x) => x.id !== t.id)
      } else {
        t.running = !t.running
      }
      renderTimers()
    }

    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.className = 'btn btn-ghost btn-sm'
    dismiss.setAttribute('aria-label', `Remove ${t.label} timer`)
    dismiss.textContent = '×'
    dismiss.onclick = () => {
      state.timers = state.timers.filter((x) => x.id !== t.id)
      renderTimers()
    }

    chip.append(lbl, clock, toggle, dismiss)
    frag.appendChild(chip)
  }
  tray.replaceChildren(frag)
}

setInterval(() => {
  let changed = false
  for (const t of state.timers) {
    if (t.running && t.remaining > 0) {
      t.remaining -= 1
      if (t.remaining === 0) t.running = false
      changed = true
    }
  }
  if (changed) renderTimers()
}, 1000)

async function resolvePhotoUrl(fileKey) {
  if (!fileKey || !client || !fileResource) return ''
  if (state.blobUrls.has(fileKey)) return state.blobUrls.get(fileKey)
  const blob = await client.files(fileResource).download(fileKey)
  const url = URL.createObjectURL(blob)
  state.blobUrls.set(fileKey, url)
  return url
}

function synthesizeSampleCookbookCard() {
  const canvas = document.createElement('canvas')
  canvas.width = 760
  canvas.height = 540
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#f8f2e4'
  ctx.fillRect(0, 0, 760, 540)
  ctx.strokeStyle = '#d6c6a8'
  ctx.lineWidth = 3
  ctx.strokeRect(20, 20, 720, 500)
  ctx.strokeStyle = '#e5dcc8'
  ctx.lineWidth = 1
  for (let y = 132; y < 490; y += 34) {
    ctx.beginPath()
    ctx.moveTo(48, y)
    ctx.lineTo(712, y)
    ctx.stroke()
  }
  ctx.fillStyle = '#a93f1f'
  ctx.font = 'bold 14px system-ui, sans-serif'
  ctx.fillText('STOCKHOLM BAKERY INDEX · CARD 14', 48, 62)
  ctx.fillStyle = '#1e1915'
  ctx.font = 'bold 34px Georgia, serif'
  ctx.fillText('Swedish Cardamom Buns', 48, 108)
  ctx.fillStyle = '#4e453c'
  ctx.font = '16px Georgia, serif'
  const lines = [
    'Makes 12 · Prep 35 min · Bake 14 min at 220 C',
    '250 ml whole milk  ·  100 g unsalted butter  ·  75 g sugar',
    '500 g bread flour  ·  1 1/2 tsp freshly ground cardamom',
    '7 g dry yeast  ·  1/2 tsp sea salt  ·  egg glaze & pearl sugar',
    '1. Warm milk to 37 C with yeast; rest 5 min until foamy.',
    '2. Knead with flour, butter & cardamom 8 min; rise 45 min.',
    '3. Roll, fold, twist into 12 knots; proof 25 min; bake 14 min.',
  ]
  lines.forEach((line, idx) => ctx.fillText(line, 48, 158 + idx * 46))
  return canvas
}

async function synthesizeSampleFile() {
  const canvas = synthesizeSampleCookbookCard()
  state.sampleCardDataUrl = canvas.toDataURL('image/jpeg', 0.9)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
  return new File([blob], 'swedish-cardamom-buns.jpg', { type: 'image/jpeg' })
}

function setSelectedFile(file) {
  if (!file) return
  if (!ACCEPTED.has(file.type)) {
    setBanner('Please choose a PNG, JPEG, or WebP recipe photo.', { error: true })
    return
  }
  if (file.size > MAX_BYTES) {
    setBanner('Photo must be 10 MB or smaller.', { error: true })
    return
  }
  if (state.selectedPreviewUrl) URL.revokeObjectURL(state.selectedPreviewUrl)
  state.selectedFile = file
  state.selectedPreviewUrl = URL.createObjectURL(file)
  $('scanPreviewImg').src = state.selectedPreviewUrl
  $('scanFileName').textContent = file.name
  $('scanPreview').hidden = false
  setBanner('')
}

function clearSelectedFile() {
  if (state.selectedPreviewUrl) URL.revokeObjectURL(state.selectedPreviewUrl)
  state.selectedFile = null
  state.selectedPreviewUrl = null
  $('scanPreviewImg').removeAttribute('src')
  $('scanPreview').hidden = true
  $('photoInput').value = ''
}

function selectRecipe(row) {
  const id = recordIdOf(row)
  if (state.selectedId !== id) {
    state.selectedId = id
    state.targetServings = Number(row.servings) || 4
    state.checkedIngredients = new Set()
    state.showSourcePhoto = false
  }
  renderAll()
}

function renderList() {
  const rows = visibleRows()
  const list = $('recipeList')
  const empty = $('emptyIndex')
  if (rows.length === 0) {
    list.replaceChildren()
    empty.hidden = false
    $('emptyIndexText').textContent = state.tab === 'public'
      ? 'No shared community recipes yet.'
      : 'No recipes match this filter.'
    return
  }
  empty.hidden = true
  const frag = document.createDocumentFragment()
  for (const row of rows) {
    const id = recordIdOf(row)
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `recipe-item${id === state.selectedId ? ' is-selected' : ''}`
    btn.onclick = () => selectRecipe(row)

    const head = document.createElement('div')
    head.className = 'recipe-item-head'
    const title = document.createElement('span')
    title.className = 'recipe-item-title'
    title.textContent = row.title || 'Untitled recipe'
    head.appendChild(title)

    const meta = document.createElement('div')
    meta.className = 'recipe-item-meta'
    const totalMin = (Number(row.prep_minutes) || 0) + (Number(row.cook_minutes) || 0)
    const parts = [row.cuisine || 'Everyday', `${totalMin} min`, `${row.servings || 4} srv`]
    if (row.isSample) parts.push('Sample')
    else if (row.is_public) parts.push('Shared')
    meta.textContent = parts.join(' · ')

    btn.append(head, meta)
    li.appendChild(btn)
    frag.appendChild(li)
  }
  list.replaceChildren(frag)
}

async function renderSourcePhoto(row) {
  const fig = $('sourceFigure')
  const img = $('sourcePhotoImg')
  if (!state.showSourcePhoto) {
    fig.hidden = true
    return
  }
  if (row.isSample) {
    if (!state.sampleCardDataUrl) {
      state.sampleCardDataUrl = synthesizeSampleCookbookCard().toDataURL('image/jpeg', 0.9)
    }
    img.src = state.sampleCardDataUrl
    fig.hidden = false
    return
  }
  if (!row.photo) {
    fig.hidden = true
    return
  }
  try {
    const url = await resolvePhotoUrl(row.photo)
    if (url && recordIdOf(findActiveRecipe()) === recordIdOf(row)) {
      img.src = url
      fig.hidden = false
    }
  } catch {
    fig.hidden = true
  }
}

function renderSheet() {
  const row = findActiveRecipe()
  const baseServings = Math.max(1, Number(row.servings) || 4)
  if (!state.targetServings || state.targetServings < 1) state.targetServings = baseServings
  const factor = state.targetServings / baseServings
  const owned = isOwnedByCurrentUser(row)

  $('sheetCuisine').textContent = row.cuisine || 'Everyday'
  $('sheetSampleBadge').hidden = !row.isSample
  $('sheetPublicBadge').hidden = row.isSample || !row.is_public
  $('saveSampleBtn').hidden = !row.isSample
  $('editRecipeBtn').hidden = !owned
  $('deleteRecipeBtn').hidden = !owned

  const hasPhoto = Boolean(row.photo || row.isSample)
  $('toggleSourceBtn').hidden = !hasPhoto
  $('toggleSourceBtn').textContent = state.showSourcePhoto ? 'Hide photo' : 'Source photo'

  $('sheetTitle').textContent = row.title || 'Untitled recipe'
  $('sheetNote').textContent = row.source_note || ''

  const prep = Number(row.prep_minutes) || 0
  const cook = Number(row.cook_minutes) || 0
  $('sheetPrep').textContent = `${prep} min`
  $('sheetCook').textContent = `${cook} min`
  $('sheetTotal').textContent = `${prep + cook} min`
  $('sheetServings').textContent = String(state.targetServings)
  $('scaleResetBtn').hidden = state.targetServings === baseServings

  // Ingredients
  const ingLines = String(row.ingredients || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const ingList = $('ingredientList')
  const ingFrag = document.createDocumentFragment()
  ingLines.forEach((line, idx) => {
    const li = document.createElement('li')
    const label = document.createElement('label')
    const checked = state.checkedIngredients.has(idx)
    label.className = `ingredient-row${checked ? ' is-checked' : ''}`
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = checked
    box.onchange = () => {
      if (box.checked) state.checkedIngredients.add(idx)
      else state.checkedIngredients.delete(idx)
      renderSheet()
    }
    const span = document.createElement('span')
    span.textContent = scaleIngredientLine(line, factor)
    label.append(box, span)
    li.appendChild(label)
    ingFrag.appendChild(li)
  })
  ingList.replaceChildren(ingFrag)
  const doneCount = state.checkedIngredients.size
  $('prepProgress').textContent = doneCount > 0 ? `${doneCount}/${ingLines.length}` : `${ingLines.length} items`
  $('resetChecksBtn').hidden = doneCount === 0

  // Steps with inline duration timer buttons
  const stepLines = String(row.steps || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\d+[.)]\s*/, '').trim())
    .filter(Boolean)
  const stepList = $('stepList')
  const stepFrag = document.createDocumentFragment()
  stepLines.forEach((stepText, idx) => {
    const li = document.createElement('li')
    li.className = 'step-item'
    const num = document.createElement('span')
    num.className = 'step-num'
    num.textContent = String(idx + 1)

    const body = document.createElement('div')
    body.className = 'step-body'
    const p = document.createElement('p')
    p.className = 'step-text'
    p.textContent = stepText
    body.appendChild(p)

    const durations = extractDurations(stepText)
    if (durations.length > 0) {
      const rowEl = document.createElement('div')
      rowEl.className = 'step-timers'
      for (const dur of durations) {
        const tBtn = document.createElement('button')
        tBtn.type = 'button'
        tBtn.className = 'timer-chip'
        tBtn.textContent = `Start ${dur.label} timer`
        tBtn.onclick = () => startTimer(`Step ${idx + 1} (${dur.label})`, dur.seconds)
        rowEl.appendChild(tBtn)
      }
      body.appendChild(rowEl)
    }

    li.append(num, body)
    stepFrag.appendChild(li)
  })
  stepList.replaceChildren(stepFrag)

  void renderSourcePhoto(row)
}

function renderAll() {
  renderList()
  renderSheet()
}

function updateAuthUi() {
  const signedIn = Boolean(state.user)
  $('signInBtn').hidden = signedIn
  $('signOutBtn').hidden = !signedIn
  $('connectAiLink').hidden = !signedIn
  $('memberEmailTag').hidden = !signedIn
  $('memberEmailTag').textContent = state.user?.email || ''
}

function syncMySubscription() {
  if (unsubMine) { unsubMine(); unsubMine = null }
  if (state.user) {
    unsubMine = subscribe('my-recipes', { limit: 60 }, ({ items }) => {
      state.myRows = items || []
      if (state.selectedId === SAMPLE_RECIPE.id && state.myRows[0]) {
        selectRecipe(state.myRows[0])
      } else {
        renderAll()
      }
    }, { onError: () => {} })
  } else {
    state.myRows = []
    if (state.tab === 'mine') {
      state.selectedId = SAMPLE_RECIPE.id
      state.targetServings = SAMPLE_RECIPE.servings
    }
    renderAll()
  }
}

function openAuthDialog(pendingAction = null) {
  state.pendingAction = pendingAction
  state.authStep = 'email'
  $('authCodeWrap').hidden = true
  $('authCode').value = ''
  $('authSubmitBtn').textContent = 'Send sign-in code'
  $('authError').hidden = true
  $('authDialog').showModal()
}

async function runScanPhoto() {
  if (!state.selectedFile) {
    setBanner('Choose a cookbook photo first.', { error: true })
    return
  }
  if (!state.user) {
    openAuthDialog({ type: 'scan' })
    return
  }
  setBusy(true)
  setBanner('Scanning recipe photo…')
  try {
    const uploaded = await client.files(fileResource).upload(state.selectedFile)
    const photoKey = uploaded?.key || uploaded?.fileKey || uploaded?.id || uploaded
    const result = await client.command('scan-recipe').execute({
      photo: photoKey,
      source_note: $('scanNoteInput').value.trim(),
      is_public: $('scanPublicCheck').checked,
    }, { idempotencyKey: crypto.randomUUID() })
    const saved = result?.record || result?.outputs || result
    clearSelectedFile()
    $('scanNoteInput').value = ''
    $('scanPublicCheck').checked = false
    setBanner('Recipe scanned and saved to your cookbook.')
    if (saved && recordIdOf(saved)) {
      state.myRows = [saved, ...state.myRows.filter((r) => recordIdOf(r) !== recordIdOf(saved))]
      state.tab = 'mine'
      selectRecipe(saved)
    }
  } catch (error) {
    setBanner(error?.message || 'Could not scan photo. Try again.', { error: true })
  } finally {
    setBusy(false)
  }
}

function openRecipeDialog(row = null) {
  if (!state.user) {
    openAuthDialog({ type: 'openDialog', row })
    return
  }
  state.editingId = row && !row.isSample ? recordIdOf(row) : null
  $('recipeDialogTitle').textContent = state.editingId ? 'Edit recipe' : 'Write recipe'
  $('recipeSubmitBtn').textContent = state.editingId ? 'Save changes' : 'Save recipe'
  $('fTitle').value = row ? (row.title || '') : ''
  $('fCuisine').value = row ? (row.cuisine || 'Everyday') : 'Everyday'
  $('fServings').value = row ? String(row.servings || 4) : '4'
  $('fPrep').value = row ? String(row.prep_minutes ?? 15) : '15'
  $('fCook').value = row ? String(row.cook_minutes ?? 20) : '20'
  $('fIngredients').value = row ? (row.ingredients || '') : ''
  $('fSteps').value = row ? (row.steps || '') : ''
  $('fNote').value = row && !row.isSample ? (row.source_note || '') : ''
  $('fPublic').checked = Boolean(row && !row.isSample && row.is_public)
  $('recipeFormError').hidden = true
  $('recipeDialog').showModal()
}

async function init() {
  const savedTheme = (() => { try { return localStorage.getItem('mise-theme') } catch { return null } })()
  applyTheme(savedTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  $('themeToggle').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')

  renderAll()

  client = await WrapflowApp.connect()
  const scanCmd = client.contract.commands.find((c) => c.name === 'scan-recipe' || c.resource === 'scan-recipe')
  const photoField = scanCmd?.fields?.find((f) => f.name === 'photo')
  fileResource = photoField?.fileResource || client.contract.files[0]?.resource || 'files'

  if (client.auth) {
    try {
      const me = await client.auth.me()
      state.user = me && me.authenticated !== false && (me.user || me.email || me.id)
        ? (me.user || me)
        : null
    } catch { state.user = null }
  }
  updateAuthUi()
  syncMySubscription()

  // Scan controls
  const dropzone = $('dropzone')
  dropzone.onclick = () => $('photoInput').click()
  dropzone.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('photoInput').click() } }
  dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add('is-dragover') }
  dropzone.ondragleave = () => dropzone.classList.remove('is-dragover')
  dropzone.ondrop = (e) => { e.preventDefault(); dropzone.classList.remove('is-dragover'); setSelectedFile(e.dataTransfer?.files?.[0]) }
  $('photoInput').onchange = (e) => setSelectedFile(e.target.files?.[0])
  $('clearPhotoBtn').onclick = clearSelectedFile
  $('openScanBtn').onclick = () => $('photoInput').click()
  $('runScanBtn').onclick = () => void runScanPhoto()

  $('sampleScanBtn').onclick = async () => {
    const file = await synthesizeSampleFile()
    setSelectedFile(file)
    $('scanNoteInput').value = 'Stockholm bakery notebook, card 14'
    selectRecipe(SAMPLE_RECIPE)
    state.showSourcePhoto = true
    renderSheet()
    setBanner('Sample cookbook card loaded. Sign in and click Extract recipe to run AI scan on your own photos.')
  }

  // Reader actions
  $('openNewBtn').onclick = () => openRecipeDialog(null)
  $('saveSampleBtn').onclick = () => openRecipeDialog(SAMPLE_RECIPE)
  $('editRecipeBtn').onclick = () => openRecipeDialog(findActiveRecipe())
  $('toggleSourceBtn').onclick = () => {
    state.showSourcePhoto = !state.showSourcePhoto
    renderSheet()
  }
  $('scaleDownBtn').onclick = () => {
    state.targetServings = Math.max(1, state.targetServings - 1)
    renderSheet()
  }
  $('scaleUpBtn').onclick = () => {
    state.targetServings = Math.min(50, state.targetServings + 1)
    renderSheet()
  }
  $('scaleResetBtn').onclick = () => {
    const row = findActiveRecipe()
    state.targetServings = Number(row.servings) || 4
    renderSheet()
  }
  $('resetChecksBtn').onclick = () => {
    state.checkedIngredients = new Set()
    renderSheet()
  }

  // Delete flow
  $('deleteRecipeBtn').onclick = () => {
    const row = findActiveRecipe()
    if (!isOwnedByCurrentUser(row)) return
    $('deleteDialogCopy').textContent = `Permanently remove "${row.title}" from your cookbook?`
    $('deleteDialog').showModal()
  }
  $('deleteCancelBtn').onclick = () => $('deleteDialog').close()
  $('deleteConfirmBtn').onclick = async () => {
    const row = findActiveRecipe()
    const id = recordIdOf(row)
    if (!id || !state.user) return
    $('deleteConfirmBtn').disabled = true
    try {
      await client.command('delete-recipe').execute({ recordId: id }, { idempotencyKey: crypto.randomUUID() })
      $('deleteDialog').close()
      state.myRows = state.myRows.filter((r) => recordIdOf(r) !== id)
      state.selectedId = state.myRows[0] ? recordIdOf(state.myRows[0]) : SAMPLE_RECIPE.id
      state.targetServings = Number(findActiveRecipe().servings) || 4
      setBanner('Recipe deleted.')
      renderAll()
    } catch (error) {
      setBanner(error?.message || 'Could not delete recipe.', { error: true })
    } finally {
      $('deleteConfirmBtn').disabled = false
    }
  }

  // Create / edit submit
  $('recipeDialogClose').onclick = () => $('recipeDialog').close()
  $('recipeCancelBtn').onclick = () => $('recipeDialog').close()
  $('recipeForm').onsubmit = async (e) => {
    e.preventDefault()
    const errEl = $('recipeFormError')
    errEl.hidden = true
    const payload = {
      title: $('fTitle').value.trim(),
      cuisine: $('fCuisine').value,
      servings: Math.max(1, Math.min(50, Number($('fServings').value) || 4)),
      prep_minutes: Math.max(0, Number($('fPrep').value) || 0),
      cook_minutes: Math.max(0, Number($('fCook').value) || 0),
      ingredients: $('fIngredients').value.trim(),
      steps: $('fSteps').value.trim(),
      source_note: $('fNote').value.trim(),
      is_public: $('fPublic').checked,
    }
    if (!payload.title || !payload.ingredients || !payload.steps) {
      errEl.textContent = 'Title, ingredients, and steps are required.'
      errEl.hidden = false
      return
    }
    setBusy(true)
    try {
      let result
      if (state.editingId) {
        result = await client.command('update-recipe').execute({
          recordId: state.editingId,
          ...payload,
        }, { idempotencyKey: crypto.randomUUID() })
      } else {
        result = await client.command('create-recipe').execute(payload, { idempotencyKey: crypto.randomUUID() })
      }
      const saved = result?.record || result?.outputs || result
      $('recipeDialog').close()
      setBanner(state.editingId ? 'Recipe updated.' : 'Recipe saved to your cookbook.')
      if (saved && recordIdOf(saved)) {
        const sid = recordIdOf(saved)
        state.myRows = [saved, ...state.myRows.filter((r) => recordIdOf(r) !== sid)]
        state.tab = 'mine'
        $('tabMine').classList.add('is-active'); $('tabMine').setAttribute('aria-selected', 'true')
        $('tabPublic').classList.remove('is-active'); $('tabPublic').setAttribute('aria-selected', 'false')
        selectRecipe(saved)
      }
    } catch (error) {
      errEl.textContent = error?.message || 'Could not save recipe.'
      errEl.hidden = false
    } finally {
      setBusy(false)
    }
  }

  // Tabs & filters
  $('tabMine').onclick = () => {
    state.tab = 'mine'
    $('tabMine').classList.add('is-active'); $('tabMine').setAttribute('aria-selected', 'true')
    $('tabPublic').classList.remove('is-active'); $('tabPublic').setAttribute('aria-selected', 'false')
    renderAll()
  }
  $('tabPublic').onclick = () => {
    state.tab = 'public'
    $('tabPublic').classList.add('is-active'); $('tabPublic').setAttribute('aria-selected', 'true')
    $('tabMine').classList.remove('is-active'); $('tabMine').setAttribute('aria-selected', 'false')
    renderAll()
  }
  for (const chip of document.querySelectorAll('#cuisineFilters .chip')) {
    chip.onclick = () => {
      state.cuisine = chip.dataset.cuisine || 'ALL'
      document.querySelectorAll('#cuisineFilters .chip').forEach((c) => c.classList.remove('is-active'))
      chip.classList.add('is-active')
      renderAll()
    }
  }
  $('searchInput').oninput = (e) => { state.search = e.target.value; renderAll() }

  // Auth dialog
  const authDialog = $('authDialog')
  $('signInBtn').onclick = () => openAuthDialog(null)
  $('authCloseBtn').onclick = () => authDialog.close()
  $('signOutBtn').onclick = async () => {
    try { await client.auth?.signOut() } catch {}
    state.user = null
    updateAuthUi()
    syncMySubscription()
  }
  $('authForm').onsubmit = async (e) => {
    e.preventDefault()
    const errEl = $('authError')
    const submitBtn = $('authSubmitBtn')
    errEl.hidden = true
    submitBtn.disabled = true
    try {
      const email = $('authEmail').value.trim()
      if (state.authStep === 'email') {
        await client.auth.requestCode({ email })
        state.pendingEmail = email
        state.authStep = 'code'
        $('authCodeWrap').hidden = false
        submitBtn.textContent = 'Verify & sign in'
        $('authCode').focus()
      } else {
        const code = $('authCode').value.trim()
        const verified = await client.auth.verifyCode({ email: state.pendingEmail, code })
        state.user = verified?.user || { email: state.pendingEmail }
        authDialog.close()
        updateAuthUi()
        syncMySubscription()
        const pending = state.pendingAction
        state.pendingAction = null
        if (pending?.type === 'scan') void runScanPhoto()
        else if (pending?.type === 'openDialog') openRecipeDialog(pending.row)
      }
    } catch (error) {
      errEl.textContent = error?.message || 'Sign-in failed. Try again.'
      errEl.hidden = false
    } finally {
      submitBtn.disabled = false
    }
  }
}

void init()
