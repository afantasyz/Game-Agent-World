import { useEffect, useState } from 'react'
import type { Bridge, Library, Snapshot } from '../shared/model'
import { installCatalog } from './game/catalog'
import { Home } from './ui/Home'
import { Game } from './ui/Game'
import './ui/theme.css'
import './ui/game.css'

import { message } from './errors'
export function App() {
  const [data, setData] = useState<Library>()
  const [scene, setScene] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  function refresh(data: Library) {
    installCatalog(data.catalog)
    setData(data)
  }
  useEffect(() => {
    window.agentWorld
      .library()
      .then(refresh)
      .catch((e) => setError(message(e)))
    return window.agentWorld.onError(setError)
  }, [])
  async function run(work: () => Promise<void>) {
    if (busy) return false
    setBusy(true)
    setError('')
    try {
      await work()
      return true
    } catch (e) {
      setError(message(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const change = (c: Parameters<Bridge['change']>[0]) =>
    run(async () => refresh(await window.agentWorld.change(c)))
  return (
    <>
      {data &&
        (scene ? (
          <Game
            initial={scene}
            zoom={data.settings.zoom}
            speech={data.speech}
            leave={() =>
              run(async () => {
                refresh(await window.agentWorld.leave())
                setScene(undefined)
              })
            }
          />
        ) : (
          <Home
            data={data}
            change={change}
            manage={(action) => run(async () => refresh(await window.agentWorld.mods(action)))}
            open={(input) =>
              run(async () => {
                const initial = await window.agentWorld.open(input)
                if (initial.catalog) installCatalog(initial.catalog)
                setScene(initial)
              })
            }
          />
        ))}
      {error && (
        <button className="toast error" role="alert" onClick={() => setError('')}>
          {error}　×
        </button>
      )}
    </>
  )
}
