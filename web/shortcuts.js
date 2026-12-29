export const SHORTCUT_GROUPS = [
  {
    id: 'nav',
    zh: '全局导航',
    en: 'Navigation',
    items: [
      { id: 'toggleSettings', def: 'Ctrl+,', zh: '打开或关闭设置', en: 'Toggle settings' },
      { id: 'searchProjects', def: 'Ctrl+K', zh: '搜索项目、任务和文件', en: 'Search projects, tasks and files' },
      { id: 'searchFiles', def: 'Ctrl+P', zh: '快速打开项目文件', en: 'Quick open project file' },
      { id: 'newSideTab', def: 'Ctrl+T', zh: '新建侧栏标签页', en: 'New side tab' },
      { id: 'closePreview', def: 'Ctrl+W', zh: '关闭当前侧栏标签页', en: 'Close side tab' },
      { id: 'toggleSidebar', def: 'Ctrl+B', zh: '展开或收起左侧项目栏', en: 'Toggle project sidebar' },
      { id: 'newTaskFocus', def: 'Ctrl+N', zh: '新对话或回到主 Agent', en: 'New chat or return to main agent' },
      { id: 'conversationHistory', def: 'Ctrl+Shift+H', zh: '项目对话历史', en: 'Project chat history' },
    ],
  },
  {
    id: 'composer',
    zh: '输入与附件',
    en: 'Composer & attachments',
    items: [
      { id: 'attachFiles', def: 'Ctrl+U', zh: '添加文件或图片', en: 'Attach files or images' },
      { id: 'attachFolder', def: 'Ctrl+Shift+U', zh: '添加文件夹', en: 'Attach a folder' },
      { id: 'captureScreen', def: 'Ctrl+Shift+S', zh: '截取屏幕（桌面版）', en: 'Capture screen (desktop)' },
    ],
  },
]

export const SHORTCUT_MAP = new Map(
  SHORTCUT_GROUPS.flatMap((g) => g.items.map((item) => [item.id, item])),
)

export const FIXED_SHORTCUTS = [
  {
    id: 'send',
    key: (sendMode) => (sendMode === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter'),
    zh: '发送任务 / 追问',
    en: 'Send task or follow-up',
  },
  {
    id: 'newline',
    key: (sendMode) => (sendMode === 'ctrl-enter' ? 'Enter' : 'Shift+Enter'),
    zh: '输入换行',
    en: 'Insert line break',
  },
  { id: 'mention', key: () => '@', zh: '引用文件、任务成果或决策', en: 'Reference files, task results, or decisions' },
  { id: 'paste', key: () => 'Ctrl+V', zh: '直接粘贴截图或文件', en: 'Paste screenshots or files' },
  { id: 'escape', key: () => 'Esc', zh: '关闭弹窗、菜单或返回上一层', en: 'Dismiss modal, menu or panel' },
]

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'])

function canonicalKeyName(key, code) {
  if (!key) return ''
  if (MODIFIER_KEYS.has(key)) return ''
  if (key === ' ') return 'Space'
  if (key === 'Escape') return 'Esc'
  if (key === 'ArrowUp') return '↑'
  if (key === 'ArrowDown') return '↓'
  if (key === 'ArrowLeft') return '←'
  if (key === 'ArrowRight') return '→'
  if (/^F([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase()
  if (key.length === 1) {
    if (/[a-z]/i.test(key)) return key.toUpperCase()
    return key
  }
  if (/^Key([A-Z])$/.test(code || '')) return code.slice(3)
  if (/^Digit([0-9])$/.test(code || '')) return code.slice(5)
  const allowed = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'])
  return allowed.has(key) ? key : ''
}

export function eventToCombo(e) {
  if (!e || e.isComposing || e.keyCode === 229) return ''
  const key = canonicalKeyName(e.key, e.code)
  if (!key) return ''
  const parts = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

export function isValidCustomCombo(combo) {
  if (typeof combo !== 'string' || !combo.trim() || combo.length > 32) return false
  const parts = combo.split('+').filter(Boolean)
  if (!parts.length) return false
  const key = parts[parts.length - 1]
  if (MODIFIER_KEYS.has(key)) return false
  const mods = parts.slice(0, -1)
  if (mods.some((m) => !['Ctrl', 'Alt', 'Shift'].includes(m))) return false
  const isFunc = /^F([1-9]|1[0-2])$/.test(key)
  if (isFunc) return true
  // Must include Ctrl or Alt so bare letters/Shift+letters never hijack typing.
  if (!mods.includes('Ctrl') && !mods.includes('Alt')) return false
  return true
}

export function resolveBinding(id, customBindings) {
  const def = SHORTCUT_MAP.get(id)?.def || ''
  const custom = customBindings && typeof customBindings[id] === 'string' ? customBindings[id].trim() : ''
  return isValidCustomCombo(custom) ? custom : def
}

export function matchesAction(e, id, customBindings) {
  if (!e || e.isComposing || e.keyCode === 229) return false
  const expected = resolveBinding(id, customBindings)
  if (!expected) return false
  return eventToCombo(e) === expected
}

export function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || '')
}

export function formatComboParts(combo) {
  const mac = isMacPlatform()
  return String(combo || '')
    .split('+')
    .filter(Boolean)
    .map((p) => (p === 'Ctrl' ? (mac ? '⌘' : 'Ctrl') : p === 'Alt' ? (mac ? '⌥' : 'Alt') : p === 'Shift' ? (mac ? '⇧' : 'Shift') : p))
}

export function formatComboLabel(combo) {
  return formatComboParts(combo).join(isMacPlatform() ? ' ' : ' + ')
}
