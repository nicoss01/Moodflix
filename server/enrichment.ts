import { db, getSetting } from './db.js'
import { lookupOmdb, type MediaIdentity } from './omdb.js'

import path from 'node:path'
import {inspectFile} from './media-tracks.js'
import {parseMediaName} from './media-identity.js'

export function folderIdentity(file:string, identity:MediaIdentity):MediaIdentity|null {
  let parent = path.dirname(file)
  if (/^(?:season|saison|s)[ ._-]*\d+$/i.test(path.basename(parent))) parent = path.dirname(parent)
  const name = path.basename(parent)
  if (!name || /^(?:moodflix|downloads?|téléchargements?|movies?|films?|séries?|series|tv|media|mnt|videos?)$/i.test(name)) return null
  const parsed = parseMediaName(name + '.mkv')
  const title = parsed.seriesTitle || parsed.title
  return {...identity,title,seriesTitle:identity.kind === 'series' ? title : null,year:parsed.year || identity.year}
}

export async function lookupFileMetadata(file:string,identity:MediaIdentity,force=false) {
  const tried = new Set<string>()
  const attempt = async (candidate:MediaIdentity|null) => {
    if (!candidate) return null
    const key = JSON.stringify([candidate.seriesTitle || candidate.title,candidate.year])
    if (tried.has(key) || !candidate.title) return null
    tried.add(key)
    return lookupOmdb(candidate,force)
  }
  const embedded = await inspectFile(file).then(probe=>probe.title,()=>'')
  if (embedded) {
    const metadata = await attempt({...identity,title:embedded,seriesTitle:identity.kind === 'series' ? embedded : null})
    if (metadata) return metadata
  }
  const filename = parseMediaName(file)
  const title = filename.seriesTitle || filename.title
  return await attempt(identity)
    || await attempt({...identity,title,seriesTitle:identity.kind === 'series' ? title : null,year:filename.year || identity.year})
    || await attempt(folderIdentity(file,identity))
}

type MediaRow={id:number;path:string;title:string;kind:'movie'|'series';series_title:string|null;season:number|null;episode:number|null;year:number|null}

function ensureConfigured(){
  if(!getSetting('OMDB_API_KEY').trim())throw new Error('Renseignez une clé API OMDb dans les paramètres pour relancer l’enrichissement.')
}

function identityFromRow(row:MediaRow):MediaIdentity{
  return{title:row.title,kind:row.kind,seriesTitle:row.series_title,season:row.season,episode:row.episode,year:row.year}
}

export async function forceEnrichMedia(id:number){
  ensureConfigured()
  const row=db.prepare('SELECT id,path,title,kind,series_title,season,episode,year FROM media WHERE id=? AND path IS NOT NULL').get(id) as MediaRow|undefined
  if(!row)throw new Error('Média local introuvable.')
  const metadata=await lookupFileMetadata(row.path,identityFromRow(row),true)
  if(!metadata)throw new Error('OMDb n’a trouvé aucune information pour ce média.')
  db.prepare(`UPDATE media SET title=@title,series_title=COALESCE(@seriesTitle,series_title),year=COALESCE(@year,year),age_rating=@ageRating,
    genres=CASE WHEN @genres='[]' THEN genres ELSE @genres END,overview=CASE WHEN @overview='' THEN overview ELSE @overview END,
    poster=CASE WHEN @poster='' THEN poster ELSE @poster END WHERE id=@id AND kind=@kind`).run({id,kind:row.kind,...metadata,genres:JSON.stringify(metadata.genres)})
  return{id,title:metadata.title}
}

export async function forceEnrichSeries(title:string){
  ensureConfigured()
  const rows=db.prepare(`SELECT id,path,title,kind,series_title,season,episode,year FROM media
    WHERE kind='series' AND path IS NOT NULL AND COALESCE(series_title,title)=? COLLATE NOCASE`).all(title) as MediaRow[]
  if(!rows.length)throw new Error('Série locale introuvable.')
  const first=rows[0]
  const identity:MediaIdentity={title,kind:'series',seriesTitle:title,season:null,episode:null,year:first.year}
  let metadata=await lookupOmdb(identity,true)
  if (!metadata) {
    const folders = new Map(rows.map(row => [path.dirname(row.path),row.path]))
    for (const file of folders.values()) {
      const candidate = folderIdentity(file,identity)
      if (candidate && candidate.seriesTitle !== title) metadata = await lookupOmdb(candidate,true)
      if (metadata) break
    }
  }
  if(!metadata)throw new Error('OMDb n’a trouvé aucune information pour cette série.')
  const officialTitle=metadata.title||title
  const result=db.prepare(`UPDATE media SET series_title=@officialTitle,year=COALESCE(@year,year),age_rating=@ageRating,
    genres=CASE WHEN @genres='[]' THEN genres ELSE @genres END,overview=CASE WHEN @overview='' THEN overview ELSE @overview END,
    poster=CASE WHEN @poster='' THEN poster ELSE @poster END
    WHERE kind='series' AND path IS NOT NULL AND COALESCE(series_title,title)=@currentTitle COLLATE NOCASE`).run({currentTitle:title,officialTitle,...metadata,genres:JSON.stringify(metadata.genres)})
  return{title:officialTitle,updated:result.changes}
}
