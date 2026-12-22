import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'

export function repository(input) {
  const raw = String(input || '').trim()
  const ssh = raw.startsWith('git@github.com:')
  const slug = raw
    .replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  const valid =
    /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/.exec(slug)
  if (
    !valid ||
    ['.', '..'].includes(valid[2]) ||
    /[. ]$/.test(valid[2]) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(valid[2])
  )
    throw Error('请输入 GitHub 的 owner/repo、HTTPS 或 SSH 仓库地址。')
  return {
    name: valid[2],
    url: ssh
      ? 'git@github.com:' + slug + '.git'
      : 'https://github.com/' + slug + '.git',
  }
}
export async function cloneRepository(
  input,
  parent,
  onProgress = () => {},
  signal,
) {
  const { name, url } = repository(input)
  if (!path.isAbsolute(parent)) throw Error('请选择绝对路径作为保存位置。')
  await fs.mkdir(parent, { recursive: true })
  const base = await fs.realpath(parent),
    target = path.join(base, name)
  try {
    await fs.lstat(target)
    throw Error('目标文件夹已经存在，请选择其他位置或直接打开已有项目。')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const staging = await fs.mkdtemp(path.join(base, '.fugue-clone-'))
  try {
    await new Promise((resolve, reject) => {
      const proc = spawn('git', ['clone', '--progress', '--', url, staging], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        signal,
      })
      let last = '',
        error
      proc.stderr.setEncoding('utf8').on('data', (s) => {
        last = (last + s).slice(-1800)
        onProgress(
          last
            .trim()
            .split(/[\r\n]+/)
            .at(-1)
            ?.slice(-220) || '正在克隆…',
        )
      })
      proc.on('error', (e) => {
        error = e
      })
      proc.on('close', (code) => {
        if (error || code !== 0)
          reject(
            Error(
              signal?.aborted
                ? '已取消克隆。'
                : last || error?.message || 'Git 克隆失败。',
            ),
          )
        else resolve()
      })
    })
    // Publish only a completed checkout. Never replace an existing destination.
    await fs.mkdir(target)
    try {
      for (const item of await fs.readdir(staging))
        await fs.rename(path.join(staging, item), path.join(target, item))
    } catch (e) {
      throw Error(
        '移动克隆结果失败，已保留文件供恢复：' +
          target +
          '、' +
          staging +
          '。' +
          e.message,
        { cause: 'preserve' },
      )
    }
    return target
  } catch (e) {
    if (e.cause === 'preserve') throw e
    if (path.dirname(staging) === base)
      await fs.rm(staging, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      })
    throw e
  } finally {
    await fs.rmdir(staging).catch(() => {})
  }
}
