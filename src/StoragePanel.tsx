import {useEffect, useState} from 'react'
import {HardDrive} from 'lucide-react'
import {api} from './api'

const space = (bytes:number) => (bytes / (1024 ** 3)).toLocaleString('fr-FR',{maximumFractionDigits:1}) + ' Gio'

export function StoragePanel() {
  const [report,setReport] = useState<Awaited<ReturnType<typeof api.storage>>>()
  const [error,setError] = useState('')
  const [confirming,setConfirming] = useState(false)
  const [moving,setMoving] = useState(false)
  const [result,setResult] = useState('')
  async function optimize() {
    setConfirming(false)
    setMoving(true)
    setResult('')
    try {
      const {moved,pending,skipped,errors} = await api.optimizeStorage()
      setResult([moved+' fichier(s) déplacé(s)',pending && pending+' en transfert dans qBittorrent',skipped && skipped+' laissé(s) sur le Pi',...errors].filter(Boolean).join(' · '))
      setReport(await api.storage())
    } catch (error:any) {setResult(error.message)}
    finally {setMoving(false)}
  }
  useEffect(() => {
    let active = true
    let busy = false
    const refresh = async () => {
      if (busy || document.hidden) return
      busy = true
      try {
        const next = await api.storage()
        if (active) { setReport(next); setError(next.warning) }
      } catch { if (active) setError('Les mesures de stockage sont indisponibles.') }
      finally { busy = false }
    }
    void refresh()
    const timer = setInterval(refresh,30000)
    document.addEventListener('visibilitychange',refresh)
    return () => {active=false; clearInterval(timer); document.removeEventListener('visibilitychange',refresh)}
  }, [])
  return <section className="storage-panel">
    <h2><HardDrive /> Stockage</h2>
    {!report && !error && <p>Mesure de l’espace disponible…</p>}
    {report?.volumes.map((v,index) => <div className="storage-volume" key={v.mountpoint || v.name + index}>
      <strong>{v.name}{!v.system && v.mountpoint && <small>{v.mountpoint}</small>}</strong>
      {v.free !== null && v.total > 0 ? <>
        <span>{space(v.free)} libres sur {space(v.total)} · {Math.round(100*v.free/v.total)} %</span>
        <meter aria-label={'Espace libre sur ' + v.name} min="0" max={v.total} low={v.total*0.1} optimum={v.total} value={v.free}/>
      </> : <span>{v.mountpoint ? 'Espace libre indisponible' : 'Disque non monté'}{v.total ? ' · ' + space(v.total) : ''}</span>}
    </div>)}
    {confirming ? <div role="group" aria-label="Confirmer l’optimisation">
      <p>Déplacer les médias du Raspberry Pi vers le dossier Moodflix du disque externe, dans la limite de la place disponible ?</p>
      <button data-focus autoFocus onClick={()=>setConfirming(false)}>Annuler</button>
      <button data-focus onClick={optimize}>Confirmer le déplacement</button>
    </div> : <button data-focus disabled={moving} onClick={()=>setConfirming(true)}>{moving ? 'Déplacement en cours…' : 'Optimisation du stockage'}</button>}
    {result && <p role="status">{result}</p>}
    {error && <p role="status">{error}</p>}
  </section>
}
