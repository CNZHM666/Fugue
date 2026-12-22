export function parseDiff(diff, paths = []) {
  const files = []
  let file, hunk, oldLine, newLine, oldEnd, newEnd
  const finalizeFile = () => {
    if (file && hunk && file.kind !== '删除' && file.kind !== '新增' && newEnd > 0) {
      file.rows.push({
        kind: 'omitted',
        text: '展开下方未改动行',
        oldStart: oldEnd + 1,
        newStart: newEnd + 1,
        count: -1,
      })
    }
  }
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finalizeFile()
      hunk = null
      oldEnd = 0
      newEnd = 0
      file = {
        path: paths[files.length] || line.slice(11),
        kind: '修改',
        adds: 0,
        removes: 0,
        rows: [],
      }
      files.push(file)
      continue
    }
    if (!file) continue
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: (.*))?/.exec(
      line,
    )
    if (range) {
      hunk = true
      oldLine = Number(range[1])
      newLine = Number(range[3])
      const oldCount = Number(range[2] ?? 1)
      const newCount = Number(range[4] ?? 1)
      const beforeOld = oldCount ? oldLine - 1 : oldLine
      const beforeNew = newCount ? newLine - 1 : newLine
      const omitted = beforeOld - oldEnd
      if (omitted > 0)
        file.rows.push({
          kind: 'omitted',
          text: omitted + ' 行未改动',
          oldStart: oldEnd + 1,
          newStart: newEnd + 1,
          count: omitted,
        })
      oldEnd = beforeOld + oldCount
      newEnd = beforeNew + newCount
      if (range[5]) file.rows.push({ kind: 'range', text: range[5] })
    } else if (hunk && ['+', '-', ' '].includes(line[0])) {
      const kind = { '+': 'add', '-': 'remove', ' ': 'context' }[line[0]]
      file.rows.push({
        kind,
        text: line.slice(1),
        old: kind !== 'add' ? oldLine++ : null,
        next: kind !== 'remove' ? newLine++ : null,
      })
      if (kind === 'add') file.adds++
      if (kind === 'remove') file.removes++
    } else if (line.startsWith('\\ No newline')) {
      file.rows.push({ kind: 'range', text: '文件末尾无换行' })
    } else if (!hunk) {
      if (line.startsWith('new file mode')) file.kind = '新增'
      if (line.startsWith('deleted file mode')) file.kind = '删除'
      if (line.startsWith('rename to ')) {
        file.kind = '重命名'
        file.rows.push({ kind: 'range', text: line })
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch')
        file.rows.push({ kind: 'range', text: '二进制文件已变更' })
      if (/^(old mode|new mode) /.test(line))
        file.rows.push({ kind: 'range', text: line })
    }
  }
  finalizeFile()
  return files
}

export const contextStep = 20

// Resolve unknown tails and avoid leaving a second control for a short remainder.
export function contextRows(row, lines, limit = 0) {
  const available = Math.max(0, lines.length - row.newStart + 1)
  const count = row.count < 0 ? available : row.count
  if (count > available) return [row]
  const take = count <= limit + contextStep ? count : limit
  const rows = Array.from({ length: take }, (_, i) => ({
    kind: 'context',
    text: lines[row.newStart + i - 1],
    old: row.oldStart + i,
    next: row.newStart + i,
  }))
  if (take < count) rows.push({
    kind: 'omitted',
    text: (count - take) + ' 行未改动',
    count: count - take,
    oldStart: row.oldStart + take,
    newStart: row.newStart + take,
  })
  return rows
}
