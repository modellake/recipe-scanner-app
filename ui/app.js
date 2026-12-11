import { app, subscribe } from '/_wrapflow/client.mjs'

const $ = (id) => document.getElementById(id)

const MAX_BYTES = 10 * 1024 * 1024
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|heic|heif)$/i

const UNICODE_FRACS = {
  '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4',
  '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
}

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

let unsubMine = null
let unsubPublic = null

const state = {
  user: app.auth?.currentUser?.() || app.user || null,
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

function getFileResource() {
  const resources = app.fileResources
  if (Array.isArray(resources) && resources.length > 0) {
    return typeof resources[0] === 'string' ? resources[0] : (resources[0]?.resource || 'files')
  }
  if (resources && typeof resources === 'object') {
    const keys = Object.keys(resources)
    if (keys.length > 0) return keys[0]
  }
  return 'files'
}

function recordIdOf(row) {
  return row?._wf_record_id || row?.id || null
}

function setBanner(text, { error = false } = {}) {
  const el = $('statusBanner')
  if (!el) return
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

function announceTimer(text) {
  const el = $('timerAnnounce')
  if (el) el.textContent = text
}

function setBusy(next) {
  state.busy = next
  $('runScanBtn').disabled = next
  $('sampleScanBtn').disabled = next
  $('photoInput').disabled = next
  $('recipeSubmitBtn').disabled = next
}

function isDarkActive() {
  const explicit = document.documentElement.dataset.theme
  if (explicit === 'dark') return true
  if (explicit === 'light') return false
  return matchMedia('(prefers-color-scheme: dark)').matches
}

function syncThemeToggleLabel() {
  $('themeToggle').textContent = isDarkActive() ? 'Light' : 'Dark'
}

function applyTheme(theme, { persist = true } = {}) {
  document.documentElement.dataset.theme = theme
  syncThemeToggleLabel()
  if (persist) {
    try { localStorage.setItem('mise-theme', theme) } catch {}
  }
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
  const list = visibleRows()
  const inVisible = list.find((r) => recordIdOf(r) === state.selectedId)
  if (inVisible) return inVisible
  if (list[0]) return list[0]
  const all = [...state.myRows, ...state.publicRows, SAMPLE_RECIPE]
  return all.find((r) => recordIdOf(r) === state.selectedId) || SAMPLE_RECIPE
}

function isOwnedByCurrentUser(row) {
  if (!row || row.isSample || !state.user) return false
  const id = recordIdOf(row)
  return state.myRows.some((r) => recordIdOf(r) === id)
}

function normalizeFractions(str) {
  return str.replace(/(\d)?([½⅓⅔¼¾⅛⅜⅝⅞])/g, (_, digit, ch) => {
    const mapped = UNICODE_FRACS[ch]
    return digit ? `${digit} ${mapped}` : mapped
  })
}

function parseQtyToken(token) {
  const trimmed = token.trim()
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

function formatScaledNumber(value, rest) {
  if (!Number.isFinite(value) || value <= 0) return '1/8'
  const isMetric = /^\s*(g|kg|mg|ml|l|dl|cl)\b/i.test(rest || '')
  if (isMetric || value >= 10) {
    if (value < 1) return String(Math.max(0.1, Math.round(value * 10) / 10))
    if (value >= 20) return String(Math.round(value))
    const half = Math.round(value * 2) / 2
    return Number.isInteger(half) ? String(half) : half.toFixed(1)
  }
  const culinary = [
    [0.125, '1/8'], [0.25, '1/4'], [1 / 3, '1/3'], [0.5, '1/2'],
    [2 / 3, '2/3'], [0.75, '3/4'], [0.875, '7/8'],
  ]
  const whole = Math.floor(value)
  const frac = value - whole
  if (frac < 0.06) return whole > 0 ? String(whole) : '1/8'
  if (frac > 0.94) return String(whole + 1)
  let best = culinary[0]
  let bestDiff = Math.abs(frac - best[0])
  for (const cand of culinary) {
    const diff = Math.abs(frac - cand[0])
    if (diff < bestDiff) { best = cand; bestDiff = diff }
  }
  return whole > 0 ? `${whole} ${best[1]}` : best[1]
}

const QTY_PART = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?)'
const INGREDIENT_QTY_RE = new RegExp(`^(${QTY_PART})(?:\\s*[-–]\\s*(${QTY_PART}))?(.*)$`)

function scaleIngredientLine(line, factor) {
  if (Math.abs(factor - 1) < 0.001) return line
  const normalized = normalizeFractions(line)
  const match = normalized.match(INGREDIENT_QTY_RE)
  if (!match) return line
  const rest = match[3] || ''
  const start = parseQtyToken(match[1]) * factor
  const end = match[2] ? parseQtyToken(match[2]) * factor : null
  const scaled = end !== null
    ? `${formatScaledNumber(start, rest)}–${formatScaledNumber(end, rest)}`
    : formatScaledNumber(start, rest)
  return `${scaled}${rest}`
}

function extractDurations(stepText) {
  const results = []
  const re = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*(hours?|hrs?|hr|minutes?|mins?|min)\b/gi
  let m
  while ((m = re.exec(stepText)) !== null) {
    const num = Number(m[1])
    const unit = m[2].toLowerCase()
    if (!Number.isFinite(num) || num <= 0 || num > 720) continue
    const isHour = unit.startsWith('h')
    const seconds = Math.round(isHour ? num * 3600 : num * 60)
    if (seconds < 30) continue
    let label
    if (isHour && num < 1) label = `${Math.round(num * 60)} min`
    else if (isHour) label = `${num} hr`
    else label = `${num} min`
    results.push({ label, seconds })
  }
  return results
}

function formatClock(totalSec) {
  const s = Math.max(0, Math.ceil(totalSec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

function remainingSeconds(timer) {
  if (!timer.running) return timer.remaining
  return Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000))
}

function startTimer(label, seconds) {
  const id = crypto.randomUUID()
  state.timers.push({
    id,
    label,
    remaining: seconds,
    endsAt: Date.now() + seconds * 1000,
    running: true,
    doneAnnounced: false,
  })
  renderTimersFull()
  announceTimer(`Started ${label} timer`)
}

function renderTimersFull() {
  const tray = $('timerTray')
  if (state.timers.length === 0) {
    tray.hidden = true
    tray.replaceChildren()
    return
  }
  tray.hidden = false
  const frag = document.createDocumentFragment()
  for (const t of state.timers) {
    const rem = remainingSeconds(t)
    const chip = document.createElement('div')
    chip.className = `active-timer${rem <= 0 ? ' is-done' : ''}`
    chip.dataset.timerId = t.id

    const lbl = document.createElement('span')
    lbl.textContent = t.label
    const clock = document.createElement('span')
    clock.className = 'active-timer-clock'
    clock.textContent = rem <= 0 ? 'Done' : formatClock(rem)

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'btn btn-ghost btn-sm'
    toggle.textContent = rem <= 0 ? 'Clear' : (t.running ? 'Pause' : 'Resume')
    toggle.onclick = () => {
      const curRem = remainingSeconds(t)
      if (curRem <= 0) {
        state.timers = state.timers.filter((x) => x.id !== t.id)
      } else if (t.running) {
        t.remaining = curRem
        t.running = false
      } else {
        t.endsAt = Date.now() + t.remaining * 1000
        t.running = true
      }
      renderTimersFull()
    }

    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.className = 'btn btn-ghost btn-sm'
    dismiss.setAttribute('aria-label', `Remove ${t.label} timer`)
    dismiss.textContent = '×'
    dismiss.onclick = () => {
      state.timers = state.timers.filter((x) => x.id !== t.id)
      renderTimersFull()
    }

    chip.append(lbl, clock, toggle, dismiss)
    frag.appendChild(chip)
  }
  tray.replaceChildren(frag)
}

function tickTimersInPlace() {
  let finishedAny = false
  for (const t of state.timers) {
    if (!t.running) continue
    const rem = remainingSeconds(t)
    t.remaining = rem
    const chip = document.querySelector(`.active-timer[data-timer-id="${t.id}"]`)
    const clockEl = chip?.querySelector('.active-timer-clock')
    if (rem <= 0) {
      t.running = false
      if (!t.doneAnnounced) {
        t.doneAnnounced = true
        announceTimer(`${t.label} timer finished`)
      }
      finishedAny = true
    } else if (clockEl) {
      clockEl.textContent = formatClock(rem)
    }
  }
  if (finishedAny) renderTimersFull()
}

setInterval(tickTimersInPlace, 500)

async function resolvePhotoUrl(fileKey) {
  if (!fileKey) return ''
  if (state.blobUrls.has(fileKey)) return state.blobUrls.get(fileKey)
  const blob = await app.files(getFileResource()).download(fileKey)
  const url = URL.createObjectURL(blob)
  state.blobUrls.set(fileKey, url)
  return url
}

function revokeAllBlobUrls() {
  for (const url of state.blobUrls.values()) {
    try { URL.revokeObjectURL(url) } catch {}
  }
  state.blobUrls.clear()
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

function isAcceptedImage(file) {
  if (!file) return false
  if (file.type && file.type.startsWith('image/')) return true
  return IMAGE_EXT_RE.test(file.name || '')
}

function setSelectedFile(file) {
  if (!file) return
  if (!isAcceptedImage(file)) {
    setBanner('Please choose an image file (PNG, JPEG, WebP, or camera photo).', { error: true })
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
  $('scanQuickRow').hidden = true
  setBanner('')
  if (matchMedia('(max-width: 960px)').matches) {
    $('scanPreview').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
}

function clearSelectedFile() {
  if (state.selectedPreviewUrl) URL.revokeObjectURL(state.selectedPreviewUrl)
  state.selectedFile = null
  state.selectedPreviewUrl = null
  $('scanPreviewImg').removeAttribute('src')
  $('scanPreview').hidden = true
  $('scanQuickRow').hidden = false
  $('photoInput').value = ''
}

function selectRecipe(row, { forceReset = false } = {}) {
  const id = recordIdOf(row)
  if (forceReset || state.selectedId !== id) {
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
  const activeId = recordIdOf(findActiveRecipe())
  const frag = document.createDocumentFragment()
  for (const row of rows) {
    const id = recordIdOf(row)
    const selected = id === activeId
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `recipe-item${selected ? ' is-selected' : ''}`
    if (selected) btn.setAttribute('aria-current', 'true')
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
  $('scaleDownBtn').disabled = state.targetServings <= 1
  $('scaleUpBtn').disabled = state.targetServings >= 50
  $('scaleResetBtn').hidden = state.targetServings === baseServings

  const ingLines = String(row.ingredients || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (const idx of [...state.checkedIngredients]) {
    if (idx >= ingLines.length) state.checkedIngredients.delete(idx)
  }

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

function startPublicSubscription() {
  if (unsubPublic) { unsubPublic(); unsubPublic = null }
  unsubPublic = subscribe('public-recipes', { limit: 60 }, ({ items }) => {
    state.publicRows = items || []
    renderAll()
  }, {
    onError: (err) => {
      if (err && err.status !== 401 && err.status !== 403) {
        setBanner('Could not refresh community recipes.', { error: true })
      }
    },
  })
}

function syncMySubscription() {
  if (unsubMine) { unsubMine(); unsubMine = null }
  unsubMine = subscribe('my-recipes', { limit: 60 }, ({ items }) => {
    const liveUser = app.auth?.currentUser?.() || app.user || null
    if (liveUser && !state.user) {
      state.user = liveUser
      updateAuthUi()
    }
    state.myRows = items || []
    if (state.selectedId === SAMPLE_RECIPE.id && state.myRows[0]) {
      selectRecipe(state.myRows[0], { forceReset: true })
    } else {
      renderAll()
    }
  }, {
    onError: (err) => {
      if (err?.status === 401 || err?.code === 'unauthorized') {
        if (!state.user) {
          state.myRows = []
          renderAll()
        }
        return
      }
      setBanner(err?.message || 'Could not load your cookbook.', { error: true })
    },
  })
}

// Start top-level subscriptions immediately on the shared singleton client
startPublicSubscription()
syncMySubscription()

function resetAuthDialogToEmail() {
  state.authStep = 'email'
  state.pendingEmail = ''
  $('authEmail').readOnly = false
  $('authCodeWrap').hidden = true
  $('authCode').required = false
  $('authCode').value = ''
  $('authChangeEmailBtn').hidden = true
  $('authStatus').hidden = true
  $('authStatus').textContent = ''
  $('authError').hidden = true
  $('authSubmitBtn').textContent = 'Send sign-in code'
}

function openAuthDialog(pendingAction = null) {
  state.pendingAction = pendingAction
  resetAuthDialogToEmail()
  $('authDialog').showModal()
  $('authEmail').focus()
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
    const uploaded = await app.files(getFileResource()).upload(state.selectedFile)
    const photoKey = uploaded?.key || uploaded?.fileKey || uploaded?.id || uploaded
    const result = await app.command('scan-recipe').execute({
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
      const sid = recordIdOf(saved)
      state.myRows = [saved, ...state.myRows.filter((r) => recordIdOf(r) !== sid)]
      if (saved.is_public) {
        state.publicRows = [saved, ...state.publicRows.filter((r) => recordIdOf(r) !== sid)]
      }
      state.tab = 'mine'
      $('tabMine').classList.add('is-active'); $('tabMine').setAttribute('aria-selected', 'true')
      $('tabPublic').classList.remove('is-active'); $('tabPublic').setAttribute('aria-selected', 'false')
      selectRecipe(saved, { forceReset: true })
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

function switchTab(nextTab) {
  state.tab = nextTab
  const isMine = nextTab === 'mine'
  $('tabMine').classList.toggle('is-active', isMine)
  $('tabMine').setAttribute('aria-selected', String(isMine))
  $('tabPublic').classList.toggle('is-active', !isMine)
  $('tabPublic').setAttribute('aria-selected', String(!isMine))
  const list = visibleRows()
  if (list[0]) selectRecipe(list[0], { forceReset: true })
  else renderAll()
}

function wireEvents() {
  const savedTheme = (() => { try { return localStorage.getItem('mise-theme') } catch { return null } })()
  if (savedTheme === 'light' || savedTheme === 'dark') applyTheme(savedTheme, { persist: false })
  else syncThemeToggleLabel()
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', syncThemeToggleLabel)
  $('themeToggle').onclick = () => applyTheme(isDarkActive() ? 'light' : 'dark')

  updateAuthUi()
  renderAll()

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
    selectRecipe(SAMPLE_RECIPE, { forceReset: true })
    setBanner(state.user
      ? 'Sample cookbook card loaded in scanner. Click Extract recipe to run AI scan.'
      : 'Sample cookbook card loaded. Sign in and click Extract recipe to run AI scan.')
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
  $('scaleHalfBtn').onclick = () => {
    const base = Math.max(1, Number(findActiveRecipe().servings) || 4)
    state.targetServings = Math.max(1, Math.round(base / 2))
    renderSheet()
  }
  $('scaleDoubleBtn').onclick = () => {
    const base = Math.max(1, Number(findActiveRecipe().servings) || 4)
    state.targetServings = Math.min(50, base * 2)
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
    $('deleteError').hidden = true
    $('deleteDialogCopy').textContent = `Permanently remove "${row.title}" from your cookbook?`
    $('deleteDialog').showModal()
  }
  $('deleteCancelBtn').onclick = () => $('deleteDialog').close()
  $('deleteConfirmBtn').onclick = async () => {
    const row = findActiveRecipe()
    const id = recordIdOf(row)
    if (!id || !state.user) return
    $('deleteConfirmBtn').disabled = true
    $('deleteError').hidden = true
    try {
      await app.command('delete-recipe').execute({}, { recordId: id, idempotencyKey: crypto.randomUUID() })
      $('deleteDialog').close()
      state.myRows = state.myRows.filter((r) => recordIdOf(r) !== id)
      state.publicRows = state.publicRows.filter((r) => recordIdOf(r) !== id)
      const nextRow = state.myRows[0] || SAMPLE_RECIPE
      selectRecipe(nextRow, { forceReset: true })
      setBanner('Recipe deleted.')
    } catch (error) {
      $('deleteError').textContent = error?.message || 'Could not delete recipe.'
      $('deleteError').hidden = false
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
      const wasEdit = Boolean(state.editingId)
      const result = wasEdit
        ? await app.command('update-recipe').execute(payload, {
            recordId: state.editingId,
            idempotencyKey: crypto.randomUUID(),
          })
        : await app.command('create-recipe').execute(payload, { idempotencyKey: crypto.randomUUID() })
      const rawSaved = result?.record || result?.outputs || result
      const sid = recordIdOf(rawSaved) || state.editingId
      const existing = state.myRows.find((r) => recordIdOf(r) === sid)
      const merged = { ...(existing || {}), ...(rawSaved || payload), id: sid, _wf_record_id: sid }
      $('recipeDialog').close()
      setBanner(wasEdit ? 'Recipe updated.' : 'Recipe saved to your cookbook.')
      if (sid) {
        if (wasEdit) {
          state.myRows = state.myRows.map((r) => (recordIdOf(r) === sid ? merged : r))
        } else {
          state.myRows = [merged, ...state.myRows.filter((r) => recordIdOf(r) !== sid)]
        }
        if (merged.is_public) {
          state.publicRows = state.publicRows.some((r) => recordIdOf(r) === sid)
            ? state.publicRows.map((r) => (recordIdOf(r) === sid ? merged : r))
            : [merged, ...state.publicRows]
        } else {
          state.publicRows = state.publicRows.filter((r) => recordIdOf(r) !== sid)
        }
        state.tab = 'mine'
        $('tabMine').classList.add('is-active'); $('tabMine').setAttribute('aria-selected', 'true')
        $('tabPublic').classList.remove('is-active'); $('tabPublic').setAttribute('aria-selected', 'false')
        selectRecipe(merged, { forceReset: true })
      }
    } catch (error) {
      errEl.textContent = error?.message || 'Could not save recipe.'
      errEl.hidden = false
    } finally {
      setBusy(false)
    }
  }

  // Tabs & filters
  $('tabMine').onclick = () => switchTab('mine')
  $('tabPublic').onclick = () => switchTab('public')
  for (const chip of document.querySelectorAll('#cuisineFilters .chip')) {
    chip.onclick = () => {
      state.cuisine = chip.dataset.cuisine || 'ALL'
      document.querySelectorAll('#cuisineFilters .chip').forEach((c) => {
        const active = c === chip
        c.classList.toggle('is-active', active)
        c.setAttribute('aria-pressed', String(active))
      })
      renderAll()
    }
  }
  $('searchInput').oninput = (e) => { state.search = e.target.value; renderAll() }

  // Auth dialog
  const authDialog = $('authDialog')
  $('signInBtn').onclick = () => openAuthDialog(null)
  $('authCloseBtn').onclick = () => authDialog.close()
  $('authChangeEmailBtn').onclick = () => {
    resetAuthDialogToEmail()
    $('authEmail').focus()
  }
  $('signOutBtn').onclick = async () => {
    try { await app.auth?.signOut() } catch {}
    if (unsubMine) { unsubMine(); unsubMine = null }
    revokeAllBlobUrls()
    clearSelectedFile()
    $('scanNoteInput').value = ''
    $('scanPublicCheck').checked = false
    state.user = null
    state.myRows = []
    state.timers = []
    renderTimersFull()
    updateAuthUi()
    selectRecipe(SAMPLE_RECIPE, { forceReset: true })
    setBanner('Signed out.')
  }
  $('authForm').onsubmit = async (e) => {
    e.preventDefault()
    const errEl = $('authError')
    const statusEl = $('authStatus')
    const submitBtn = $('authSubmitBtn')
    errEl.hidden = true
    submitBtn.disabled = true
    try {
      if (state.authStep === 'email') {
        const email = $('authEmail').value.trim()
        await app.auth.requestCode({ email })
        state.pendingEmail = email
        state.authStep = 'code'
        $('authEmail').readOnly = true
        $('authCodeWrap').hidden = false
        $('authCode').required = true
        $('authChangeEmailBtn').hidden = false
        statusEl.textContent = 'If this address has access, a 6-digit code is on its way.'
        statusEl.hidden = false
        submitBtn.textContent = 'Verify & sign in'
        $('authCode').focus()
      } else {
        const code = $('authCode').value.trim()
        const verified = await app.auth.verifyCode({ email: state.pendingEmail, code })
        state.user = app.auth?.currentUser?.() || app.user || verified?.user || { email: state.pendingEmail }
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

  // Clean lifecycle teardown/re-subscribe across bfcache
  window.addEventListener('pagehide', () => {
    if (unsubPublic) { unsubPublic(); unsubPublic = null }
    if (unsubMine) { unsubMine(); unsubMine = null }
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      startPublicSubscription()
      syncMySubscription()
    }
  })
}

wireEvents()
