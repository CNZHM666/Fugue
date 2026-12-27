import { icon as glyph } from '/ui.js'
import { getClientQuotaSnapshot,quotaState } from '/quota-ui.js'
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
export function sameModelProvider(a,b) {
  return brandOf(a) === brandOf(b) && (brandOf(a) !== 'codebuddy' ||
    (profiles[a]?.region || 'cn') === (profiles[b]?.region || 'cn'))
}
export function retargetAssignment(token, id) {
  const match = /^@([\w-]+)(:\S+)?$/.exec(token || '')
  const from = match?.[1] === 'agy' ? 'antigravity' : match?.[1]
  return '@' + id + (from && sameModelProvider(from,id) ? match[2] || '' : '')
}
export function brandAccounts(ids, current) {
  const brands = new Map()
  for (const id of ids) {
    const brand = brandOf(id)
    if (!brands.has(brand) || id === current) brands.set(brand, id)
  }
  return [...brands.values()]
}
function formatShortReset(ts) {
  if (!ts) return ''
  const diff = ts - Date.now()
  if (diff <= 0 || diff > 2.5 * 3600000) return ''
  const mins = Math.max(1, Math.round(diff / 60000))
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60), m = mins % 60
  return m >= 10 ? `${h}h${m}m` : `${h}h`
}
function paintAccount(node) {
  const {account,alias,fallback,brand}=node.dataset
  const {email,remaining,h5Reset,nickname}=getClientQuotaSnapshot(account)||{}
  const primary=nickname||alias||email||fallback
  const pct=Number.isFinite(remaining)?Math.round(remaining)+'%':''
  const expiring=pct&&remaining>0?formatShortReset(h5Reset):''
  const quota=node.querySelector('.accountRemaining')
  const nameEl=node.querySelector('.accountName')
  if(nameEl)nameEl.textContent=primary
  if(quota){
    quota.dataset.level=quotaState(remaining)
    quota.dataset.expiring=expiring?'true':'false'
    quota.textContent=expiring?`${pct} · ${expiring}`:pct
    quota.title=pct?(expiring?`最低剩余额度 ${pct} · 5h 窗口 ${expiring} 后重置（临期优先）`:`最低剩余额度 ${pct}`):''
  }
  node.title=[...new Set([primary,email,quota?.title].filter(Boolean))].join(' · ')
  if(brand)node.setAttribute('aria-label',brand+' 账号 · '+node.title)
}
function showAccounts(wrapper) {
  const options=[...wrapper.querySelectorAll('[role=option]')]
  const selected=options.find(o=>o.getAttribute('aria-selected')==='true')
  const seen=new Set()
  for(const opt of [selected,...options]){
    if(!opt||seen.has(opt))continue
    const id=opt.dataset.account
    opt.hidden=[...seen].some(other=>getClientQuotaSnapshot(other.dataset.account)?.aliases?.includes(id)
      && getClientQuotaSnapshot(id)?.aliases?.includes(other.dataset.account))
    seen.add(opt)
  }
  const button=wrapper.querySelector('.modelAccount')
  button.disabled=options.filter(o=>!o.hidden).length<2
  if(button.disabled&&wrapper.lastChild.matches(':popover-open'))wrapper.lastChild.hidePopover()
}
document.addEventListener('fugue:quota-updated',()=>{
  for(const node of document.querySelectorAll('.accountPicker [data-account]'))paintAccount(node)
  for(const wrapper of document.querySelectorAll('.accountPicker:has([role=option])'))showAccounts(wrapper)
})
export function accountControl(ids, current, change) {
  const group = ids.filter(id => brandOf(id) === brandOf(current))
  if (group.length < 2) {
    const wrap = document.createElement('div')
    wrap.className = 'accountPicker singleAccount'
    const row = document.createElement('div')
    row.className = 'singleAccountInfo'
    const label = agentLabel(current)
    Object.assign(row.dataset, { account: current, alias: label, fallback: label })
    const name = document.createElement('strong')
    name.className = 'accountName'
    name.textContent = label
    const quota = document.createElement('small')
    quota.className = 'accountRemaining'
    row.append(name, quota)
    paintAccount(row)
    wrap.append(row)
    return wrap
  }
  const brand = brandOf(current)
  const brandName = brands[brand]?.[0] || agentLabel(brand)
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
  const wrapper=document.createElement('div')
  wrapper.className='accountPicker'
  const button=document.createElement('button')
  button.type='button'
  button.className='modelAccount'
  button.setAttribute('aria-expanded','false')
  button.setAttribute('aria-haspopup','listbox')
  const menu=document.createElement('div')
  menu.className='accountChoices'
  menu.popover='auto'
  menu.setAttribute('role','listbox')
  menu.setAttribute('aria-label',brandName+' 账号')
  wrapper.append(button,menu)
  menu.ontoggle=()=>button.setAttribute('aria-expanded',String(menu.matches(':popover-open')))
  const position=()=>{
    if(!menu.matches(':popover-open'))return
    const r=button.getBoundingClientRect()
    menu.style.minWidth=Math.min(innerWidth-16,Math.max(276,r.width))+'px'
    menu.style.maxHeight=Math.min(278,Math.max(r.top,innerHeight-r.bottom)-14)+'px'
    menu.style.left=Math.max(8,Math.min(r.left,innerWidth-menu.offsetWidth-8))+'px'
    menu.style.top=Math.max(8,r.bottom+6+menu.offsetHeight<innerHeight?r.bottom+4:r.top-menu.offsetHeight-4)+'px'
  }
  button.onclick=()=>{
    if(!menu.togglePopover())return
    position()
    // The parent picker can grow upward when its models arrive.
    const observer=new ResizeObserver(position)
    observer.observe(wrapper.closest('[popover]')||wrapper)
    menu.addEventListener('beforetoggle',()=>observer.disconnect(),{once:true})
    const selected=menu.querySelector('[aria-selected=true]')
    selected?.focus({preventScroll:true})
    selected?.scrollIntoView({block:'nearest'})
  }
  menu.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown'].includes(e.key))return
    e.preventDefault()
    const items=[...menu.children].filter(n=>!n.hidden),i=items.indexOf(document.activeElement)
    items[(i+(e.key==='ArrowUp'?-1:1)+items.length)%items.length].focus()
  }
  for (let i = 0; i < group.length; i++) {
    const id = group[i]
    const shortName = stripBrand(agentLabel(id))
    const alias=isGenericName(shortName)?'':shortName
    const fallback=id===brand?'主账号':shortName||'账号 '+(i+1)
    const opt=document.createElement('button')
    opt.type='button'
    opt.setAttribute('role','option')
    opt.setAttribute('aria-selected',String(current===id))
    const label=document.createElement('span'),quota=document.createElement('small')
    label.className='accountName'
    quota.className='accountRemaining'
    Object.assign(opt.dataset,{account:id,alias,fallback})
    const check=glyph('check',15)
    check.classList.add('accountCheck')
    opt.append(check,label,quota)
    paintAccount(opt)
    if(current===id){
      Object.assign(button.dataset,{account:id,alias,fallback,brand:brandName})
      button.append(mark(current),label.cloneNode(true),quota.cloneNode(true),glyph('down',14))
      paintAccount(button)
    }
    opt.onclick=()=>{menu.hidePopover();button.focus();if(id!==current)change(id)}
    menu.append(opt)
  }
  showAccounts(wrapper)
  return wrapper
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
