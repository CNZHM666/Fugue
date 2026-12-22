import { icon as glyph } from '/ui.js'
import { getClientQuotaSnapshot } from '/quota-ui.js'
// Historical usage and imported conversations retain their original display names.
const names={amp:'Amp',codebuddy:'CodeBuddy',droid:'Factory Droid',pi:'Pi',opencode:'OpenCode',gemini:'Gemini CLI',copilot:'GitHub Copilot',cursor:'Cursor Agent',qwen:'Qwen Code'}
const brands = {
  codex: ['Codex', 'codex'],
  claude: ['Claude Code', 'claude-color'],
  antigravity: ['Antigravity', 'antigravity-color'],
  pi: ['Pi', 'pi'],
  opencode: ['OpenCode', 'opencode'],
  codebuddy: ['WorkBuddy / CodeBuddy','codebuddy'],
  deepseek: ['DeepSeek Harness','deepseek'],
  zcode:['ZCode','zcode'],
  trae:['TRAE 国内版','trae'],
  cursoragent:['Grok Build','grok-build'],
  qoder:['Qoder 国际版','qoder'],
  qodercn:['Qoder 国内版','qoder'],
}
const monochrome = new Set(['codex', 'pi', 'opencode','cursoragent'])
let profiles = {}
export const brandOf = id => profiles[id]?.protocol || id
export function brandAccounts(ids, current) {
  const brands = new Map()
  for (const id of ids) {
    const brand = brandOf(id)
    if (!brands.has(brand) || id === current) brands.set(brand, id)
  }
  return [...brands.values()]
}
export function accountControl(ids, current, change) {
  const group = ids.filter(id => brandOf(id) === brandOf(current))
  if (group.length < 2) {
    const name = document.createElement('strong')
    name.textContent = agentLabel(current)
    return name
  }
  const brand = brandOf(current)
  const brandName = agentLabel(brand)
  const stripBrand = (raw) => {
    let s = String(raw || '').trim()
    for (const prefix of [brandName + ' · ', 'Cursor Agent · ']) {
      if (s.startsWith(prefix)) s = s.slice(prefix.length).trim()
    }
    return s
  }
  const isGenericName = (name) => {
    const low = name.toLowerCase()
    const bLow = brandName.toLowerCase()
    return !name || low === bLow || new RegExp('^' + bLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\d+$', 'i').test(name)
  }
  const select = document.createElement('select')
  select.className = 'modelAccount'
  select.setAttribute('aria-label', brandName + ' 账号')
  for (let i = 0; i < group.length; i++) {
    const id = group[i]
    const snap = getClientQuotaSnapshot(id)
    const shortName = stripBrand(agentLabel(id))
    const email = (snap?.email || '').trim()
    const primary = !isGenericName(shortName)
      ? shortName
      : email || (id === brand ? '主账号' : shortName || `账号 ${i + 1}`)
    const pct = snap && Number.isFinite(snap.remaining) ? Math.round(snap.remaining) + '%' : ''
    const opt = new Option([primary, pct].filter(Boolean).join(' · '), id)
    opt.title = [shortName, email, pct].filter((v, idx, arr) => v && arr.indexOf(v) === idx).join(' · ')
    select.add(opt)
  }
  select.value = current
  select.onchange = () => change(select.value)
  return select
}
export function setProfiles(values) {
  profiles = values || {}
}
export const agentLabel = (name) => profiles[name]?.label || brands[name]?.[0] || names[name] || name
export function mark(name) {
  const icon = document.createElement('span')
  icon.className = 'agentMark'
  name = profiles[name]?.protocol || name
  if (brands[name]) {
    const img = document.createElement('img')
    img.alt = ''
    img.src = '/icons/' + brands[name][1] + (['zcode','trae','qoder','qodercn'].includes(name)?'.png':'.svg')
    if (monochrome.has(name)) icon.classList.add('themeAware')
    icon.append(img)
  } else icon.append(glyph('terminal'))
  icon.setAttribute('aria-hidden', 'true')
  return icon
}
export function decorateSelect(select, describe = agentLabel) {
  let wrap = select.closest('.agentPicker')
  if (!wrap) {
    wrap = document.createElement('div')
    wrap.className = 'agentPicker'
    select.replaceWith(wrap)
    wrap.append(select)
  }
  wrap.querySelectorAll('details').forEach((n) => n.remove())
  select.hidden = true
  const menu = document.createElement('details'),
    trigger = document.createElement('summary'),
    list = document.createElement('div')
  list.className = 'agentChoices'
  trigger.setAttribute(
    'aria-label',
    select.getAttribute('aria-label') || '选择 Agent',
  )
  const chevron = document.createElement('i')
  chevron.className = 'agentChevron'
  chevron.setAttribute('aria-hidden', 'true')
  const paint = () => {
    trigger.title = describe(select.value)
    for (const [i, item] of [...list.children].entries())
      item.setAttribute('aria-pressed', String(select.options[i].selected))
    trigger.replaceChildren(
      mark(select.value),
      Object.assign(document.createElement('span'), {
        className: 'agentName',
        textContent: describe(select.value),
      }),
      chevron,
    )
  }
  for (const option of select.options) {
    const b = document.createElement('button')
    b.type = 'button'
    b.append(
      mark(option.value),
      document.createTextNode(agentLabel(option.value)),
    )
    b.onclick = () => {
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      paint()
      menu.open = false
      trigger.focus()
    }
    list.append(b)
  }
  menu.addEventListener('focusout', (e) => {
    if (!menu.contains(e.relatedTarget)) menu.open = false
  })
  menu.ontoggle = () => trigger.setAttribute('aria-expanded', String(menu.open))
  trigger.setAttribute('aria-expanded', 'false')
  menu.onkeydown = (e) => {
    if (e.key === 'Escape' && menu.open) {
      e.preventDefault()
      e.stopPropagation()
      menu.open = false
      trigger.focus()
    } else if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      menu.open = true
      const choices = [...list.children],
        index = choices.indexOf(document.activeElement)
      const direction = e.key === 'ArrowDown' ? 1 : -1
      const next =
        index < 0
          ? direction > 0
            ? 0
            : choices.length - 1
          : (index + direction + choices.length) % choices.length
      choices[next]?.focus()
    }
  }
  paint()
  menu.append(trigger, list)
  wrap.append(menu)
  wrap.onchange = paint
  return wrap
}

export const effortLabel = (level) =>
  ({
    none: '关闭',
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '超高',
    max: '最大',
    ultra: '极致',
    persistent: '持续',
  })[level] || level
export function formatModelName(raw = '') {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/-fixture$/i.test(s)) return s
  return s
    .replace(/(^|[-_\s])(\d)-(\d)(?=$|[-_\s])/g, '$1$2.$3')
    .replace(/(^|[-_/\s])([a-z]+)/g, (_, sep, word) => {
      if (word === 'deepseek') return sep + 'DeepSeek'
      if (word === 'glm') return sep + 'GLM'
      if (word === 'gpt') return sep + 'GPT'
      if (word === 'openai') return sep + 'OpenAI'
      if (word === 'llm' || word === 'ai' || word === 'vl' || word === 'oss') return sep + word.toUpperCase()
      return sep + word[0].toUpperCase() + word.slice(1)
    })
}
export function agentSummary(agent, model, effort) {
  const pretty = formatModelName(model)
  return [pretty && profiles[agent]?.label ? agentLabel(agent) + ' · ' + pretty : pretty || agentLabel(agent), effort && effortLabel(effort)]
    .filter(Boolean)
    .join(' · ')
}
export function assignmentInfo(token = '') {
  const [encoded = '', effort] = token.split('~')
  let model = encoded
  try {
    model = decodeURIComponent(encoded)
  } catch {}
  return { model, effort, suffix: effort ? '-' + effortLabel(effort) : '' }
}
