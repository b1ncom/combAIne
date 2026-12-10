// UI side of the example plugin: a plain ES module, no build step.
// app.React is the app's own React; app.h is React.createElement.
export function activate(app) {
  const { h, React } = app

  function Stats() {
    const [stats, setStats] = React.useState(null)
    React.useEffect(() => { app.request('GET', '/x/example/stats').then(setStats).catch(() => setStats({ byStatus: {}, runs: 0 })) }, [])
    if (!stats) return null
    return h('div', { className: 'agent-form' },
      h('header', null, h('h2', null, 'Stats')),
      h('div', { className: 'props' },
        ...Object.entries(stats.byStatus).map(([status, n]) => h('div', { className: 'prop', key: status }, status, h('span', null, n))),
        h('div', { className: 'prop' }, 'agent runs finished', h('span', null, stats.runs)),
      ),
    )
  }

  // A tab in the top bar.
  app.addTab({ id: 'stats', title: 'Stats', render: () => h(Stats) })

  // A block inside the task card.
  app.addTaskPanel({ id: 'age', title: 'Example', render: ({ task }) => h('p', { className: 'hint' }, `Created ${new Date(task.createdAt).toLocaleString()}`) })

  // Styles: anything in the app can be restyled.
  // app.addStyle(':root { --accent: #30d158; }')
}
