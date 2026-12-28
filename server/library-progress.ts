import {EventEmitter} from 'node:events'
import type {LibraryProgress} from '../shared/library-progress.js'

export const libraryEvents = new EventEmitter()
export let libraryProgress:LibraryProgress|null = null

// Scans and storage operations share the library file lock.
export function reportLibraryProgress(title:string,detail:string,current=0,total=0) {
  const started = !libraryProgress
  libraryProgress = {title,detail,current,total}
  if (started) libraryEvents.emit('change')
}

export function endLibraryProgress() {
  libraryProgress = null
  libraryEvents.emit('change')
}
