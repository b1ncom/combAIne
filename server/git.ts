import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function git(cwd: string, args: string[], opts: { raw?: boolean } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()))
      else resolve(opts.raw ? stdout : stdout.trim())
    })
  })
}

export async function isRepo(dir: string) {
  try {
    return (await git(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true'
  } catch {
    return false
  }
}

export async function addWorktree(repo: string, worktree: string, branch: string) {
  const baseSha = await git(repo, ['rev-parse', 'HEAD'])
  fs.mkdirSync(path.dirname(worktree), { recursive: true })
  await git(repo, ['worktree', 'add', '-b', branch, worktree, baseSha])
  return baseSha
}

export async function removeWorktree(repo: string, worktree: string) {
  if (fs.existsSync(worktree)) await git(repo, ['worktree', 'remove', '--force', worktree])
  await git(repo, ['worktree', 'prune']).catch(() => {})
}

export type DiffFile = { path: string; status: string; before: string; after: string; skipped?: string }

const MAX = 400_000
const looksBinary = (s: string) => s.slice(0, 8000).includes('\u0000')

/** Всё, что агент изменил относительно базового коммита: и закоммиченное, и нет. */
export async function diff(run: { repo: string; worktree?: string; branch?: string; baseSha: string }): Promise<DiffFile[]> {
  const live = run.worktree && fs.existsSync(run.worktree)
  let names: string
  if (live) {
    await git(run.worktree!, ['add', '-A'])
    names = await git(run.worktree!, ['diff', '--cached', '--name-status', '--no-renames', '-z', run.baseSha], { raw: true })
  } else {
    names = await git(run.repo, ['diff', '--name-status', '--no-renames', '-z', run.baseSha, run.branch!], { raw: true })
  }
  const parts = names.split('\0').filter(Boolean)
  const files: DiffFile[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]
    const p = parts[i + 1]
    const before = status === 'A' ? '' : await git(run.repo, ['show', `${run.baseSha}:${p}`], { raw: true }).catch(() => '')
    let after = ''
    if (status !== 'D') {
      after = live
        ? await fs.promises.readFile(path.join(run.worktree!, p), 'utf8').catch(() => '')
        : await git(run.repo, ['show', `${run.branch}:${p}`], { raw: true }).catch(() => '')
    }
    const f: DiffFile = { path: p, status, before, after }
    if (looksBinary(before) || looksBinary(after)) Object.assign(f, { before: '', after: '', skipped: 'бинарный файл' })
    else if (before.length > MAX || after.length > MAX) Object.assign(f, { before: '', after: '', skipped: 'слишком большой файл' })
    files.push(f)
  }
  return files
}

/** Фиксирует работу агента коммитом в его ветке и убирает worktree. Ветка остаётся. */
export async function commitAndDetach(run: { repo: string; worktree: string }, message: string) {
  if (fs.existsSync(run.worktree)) {
    await git(run.worktree, ['add', '-A'])
    const dirty = await git(run.worktree, ['status', '--porcelain'])
    if (dirty) await git(run.worktree, ['commit', '-m', message])
  }
  await removeWorktree(run.repo, run.worktree)
}

export async function discard(run: { repo: string; worktree?: string; branch?: string }) {
  if (run.worktree) await removeWorktree(run.repo, run.worktree)
  if (run.branch) await git(run.repo, ['branch', '-D', run.branch]).catch(() => {})
}
