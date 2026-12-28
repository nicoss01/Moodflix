import fs from 'node:fs'
import {db} from './db.js'

export type MediaMove = {media_id:number;source:string;destination:string;size:number;torrent_hash:string|null;torrent_root:string|null}
const insertMove = db.prepare(`INSERT OR REPLACE INTO media_moves(media_id,source,destination,size,torrent_hash,torrent_root)
  VALUES(@media_id,@source,@destination,@size,@torrent_hash,@torrent_root)`)

export function recordMove(move:MediaMove) {insertMove.run(move)}

// qBittorrent can finish an asynchronous move after Moodflix has restarted.
export function adoptMovedFile(file:string) {
  const move = db.prepare('SELECT * FROM media_moves WHERE destination=?').get(file) as MediaMove | undefined
  if (!move) return true
  const destination = fs.statSync(file,{throwIfNoEntry:false})
  if (!destination?.isFile() || destination.size !== move.size || fs.existsSync(move.source)) return false
  db.transaction(()=>{
    db.prepare('UPDATE media SET path=?,available=1,disk_offline=0 WHERE id=? AND path=?').run(file,move.media_id,move.source)
    db.prepare('DELETE FROM file_probes WHERE path=?').run(move.source)
    if (move.torrent_hash) db.prepare('UPDATE torrent_imports SET content_path=? WHERE hash=?').run(move.torrent_root,move.torrent_hash)
    db.prepare('DELETE FROM media_moves WHERE media_id=?').run(move.media_id)
  })()
  return true
}

export function finishPendingMoves() {
  const moves = db.prepare('SELECT destination FROM media_moves').all() as {destination:string}[]
  for (const move of moves) adoptMovedFile(move.destination)
}
