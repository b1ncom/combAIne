// Server side of the example plugin. Runs inside CombAIne with the app's permissions.
// activate(ctx) is called when the plugin is switched on; return a function to clean up.
export function activate(ctx) {
  // Own API method: GET /api/x/example/stats
  ctx.route('GET', '/stats', () => {
    const byStatus = {}
    for (const t of ctx.data.tasks) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1
    return { byStatus, runs: ctx.storage.get('runs') ?? 0 }
  })

  // React to core events: count finished agent runs in the plugin's own storage.
  ctx.on('runDone', (task, run) => {
    if (run.status === 'done') ctx.storage.set('runs', (ctx.storage.get('runs') ?? 0) + 1)
  })

  // A task source written in code would look like this:
  // ctx.source({ name: 'My tracker', everyMin: 30, fetch: async () => [{ title: '…', url: 'https://…' }] })
}
