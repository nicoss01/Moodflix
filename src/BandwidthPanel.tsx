import {useEffect, useState} from 'react'
import {Gauge} from 'lucide-react'
import {api} from './api'

export function BandwidthPanel() {
  const [download, setDownload] = useState('')
  const [upload, setUpload] = useState('')
  const [alternative, setAlternative] = useState<boolean | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    setBusy(true)
    setAlternative(null)
    setMessage('')
    api.bandwidth().then(limits => {
      if (!active) return
      setDownload(String(limits.download))
      setUpload(String(limits.upload))
      setAlternative(limits.alternative)
    }).catch(() => {
      if (active) setMessage('Lecture des limites impossible. Vérifiez la connexion à qBittorrent.')
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [refresh])

  async function apply(event: React.FormEvent) {
    event.preventDefault()
    if (busy || alternative === null) return
    setBusy(true)
    setMessage('')
    try {
      await api.saveBandwidth(Number(download), Number(upload), alternative)
      setMessage('Limites appliquées par qBittorrent.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Impossible d’appliquer les limites.')
    } finally { setBusy(false) }
  }

  return <section className="storage-panel">
    <h2><Gauge /> Bande passante des torrents</h2>
    <p>Ces limites sont partagées entre tous les torrents. Saisissez 0 pour un débit illimité dans le sens choisi.</p>
    <form onSubmit={apply}>
      {alternative !== null && <>
        <p>Mode qBittorrent actif · {alternative ? 'limites alternatives' : 'limites normales'}</p>
        <div className="settings-grid">
          <label>Téléchargement (Kio/s)
            <input data-focus type="number" inputMode="numeric" min="0" max="2097151" step="1" required disabled={busy} value={download} onChange={e => {setDownload(e.target.value); setMessage('')}} />
          </label>
          <label>Envoi (Kio/s)
            <input data-focus type="number" inputMode="numeric" min="0" max="2097151" step="1" required disabled={busy} value={upload} onChange={e => {setUpload(e.target.value); setMessage('')}} />
          </label>
        </div>
      </>}
      <p role="status">{busy ? 'Communication avec qBittorrent…' : message}</p>
      <div className="update-actions">
        {alternative !== null && <button data-focus type="submit" disabled={busy}>Appliquer les limites</button>}
        <button data-focus type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>Relire les limites</button>
      </div>
    </form>
  </section>
}
