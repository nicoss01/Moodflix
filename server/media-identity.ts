import path from 'node:path'

export function parseMediaName(file:string){
  const base=path.basename(file,path.extname(file)).replace(/[._]+/g,' ').replace(/\s+/g,' ').trim()
  const episode=base.match(/^(.+?)(?:\s*[-–—]\s*|\s+)(?:S(?:eason|aison)?\s*(\d{1,2})\s*E(?:pisode)?\s*(\d{1,3})|(\d{1,2})\s*x\s*(\d{1,3}))(?:\b|\s|[-–—])/i)
  const year=base.match(/\b(19\d{2}|20\d{2})\b/)
  if(episode){const season=Number(episode[2]||episode[4]),number=Number(episode[3]||episode[5]),seriesTitle=episode[1].trim();return{title:`${seriesTitle} — S${season} E${number}`,kind:'series' as const,seriesTitle,season,episode:number,year:year?+year[1]:null}}

  // Beaucoup de bibliothèques utilisent Show/Saison 01/02 - Titre.mkv : le nom
  // de fichier ne contient alors pas S01E02, mais le dossier fournit la saison.
  const parent=path.basename(path.dirname(file)).replace(/[._]+/g,' ').trim()
  const seasonFolder=parent.match(/^(?:season|saison)\s*(\d{1,2})$/i)
  const numbered = base.match(/^S(\d{1,2})\s*E(\d{1,3})\b/i)
  if (numbered) {
    const season=Number(numbered[1]),episode=Number(numbered[2])
    const seriesTitle=seasonFolder ? path.basename(path.dirname(path.dirname(file))).replace(/[._]+/g,' ').trim() : parent
    return {title:seriesTitle+' — S'+season+' E'+episode,kind:'series' as const,seriesTitle,season,episode,year:year?+year[1]:null}
  }
  const folderEpisode=base.match(/^(?:e(?:pisode)?|ep(?:isode)?)?\s*(\d{1,3})(?:\b|\s*[-–—])/i)
    ||base.match(/(?:^|\s)(?:e(?:pisode)?|ep(?:isode)?)\s*(\d{1,3})\b/i)
    ||base.match(/(?:^|\s[-–—]\s*)(\d{1,3})(?:\b|\s*[-–—])/i)
  if(seasonFolder&&folderEpisode){const season=Number(seasonFolder[1]),number=Number(folderEpisode[1]),seriesTitle=path.basename(path.dirname(path.dirname(file))).replace(/[._]+/g,' ').trim();return{title:`${seriesTitle} — S${season} E${number}`,kind:'series' as const,seriesTitle,season,episode:number,year:year?+year[1]:null}}
  return{title:base.replace(/\b(19\d{2}|20\d{2})\b.*$/,'').trim(),kind:'movie' as const,seriesTitle:null,season:null,episode:null,year:year?+year[1]:null}
}

