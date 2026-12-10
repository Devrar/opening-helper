import { ExplorePage } from './pages/ExplorePage'
import { RepertoirePage } from './pages/RepertoirePage'
import { RepertoiresPage } from './pages/RepertoiresPage'
import { TrainPage } from './pages/TrainPage'
import { useRoute } from './lib/router'

export default function App() {
  const { path, params } = useRoute()
  const section = path.startsWith('/train') ? 'train' : path.startsWith('/explore') ? 'explore' : 'reps'

  let page
  const repMatch = path.match(/^\/rep\/(\d+)/)
  if (repMatch) {
    const node = params.get('node')
    page = (
      <RepertoirePage
        key={path + (node ?? '')}
        id={Number(repMatch[1])}
        initialNode={node ? Number(node) : null}
        startEditing={params.get('edit') === '1'}
      />
    )
  } else if (section === 'train') {
    const reps = (params.get('reps') ?? '').split(',').filter(Boolean).map(Number)
    const node = params.get('node')
    page = <TrainPage repIds={reps} throughNode={node ? Number(node) : null} />
  } else if (section === 'explore') {
    page = <ExplorePage />
  } else {
    page = <RepertoiresPage />
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brand-mark">♞</span> Opening Helper
        </a>
        <nav>
          <a href="#/" className={section === 'reps' ? 'active' : ''}>Repertoires</a>
          <a href="#/train" className={section === 'train' ? 'active' : ''}>Train</a>
          <a href="#/explore" className={section === 'explore' ? 'active' : ''}>Explore</a>
        </nav>
      </header>
      <main>{page}</main>
    </>
  )
}
