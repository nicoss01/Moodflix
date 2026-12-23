import type {ChildProcess} from 'node:child_process'
export type ReleaseState = {current:string; previous:string; pending:boolean; rollback?:boolean}
export function releaseDir(root:string,name:string):string
export function readRelease(root:string):Promise<ReleaseState>
export function saveRelease(root:string,state:ReleaseState):Promise<void>
export function launchServer(dir:string,env:NodeJS.ProcessEnv):ChildProcess
export function waitHealthy(child:ChildProcess):Promise<void>
