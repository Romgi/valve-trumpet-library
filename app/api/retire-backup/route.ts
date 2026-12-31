import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { get, list, del, BlobPreconditionFailedError } from '@vercel/blob'
import { sameData } from '@/app/changes'
import type { RecordItem } from '@/app/music'
import * as gcs from '@/app/gcs'
import { validAudio } from '@/app/audioFiles'
import { validSheet } from '@/app/storage'

export const maxDuration = 300
export const dynamic = 'force-dynamic'

const [until, tokenHash, fingerprint, storeHash, signingKey] = (process.env.VALVE_MOVE_GUARD || '').split('.')
const hash = (s:string) => createHash('sha256').update(s).digest('hex')
const hex = /^[a-f0-9]{64}$/
function authorized(req: Request) {
  if (process.env.VERCEL_ENV !== 'production' || process.env.VALVE_PRIVATE_PROJECT !== 'enabled' ||
      process.env.VALVE_STORAGE !== 'google' ||
      process.env.VALVE_GCS_BUCKET !== 'valve-trumpet-library-426251223051' ||
      !process.env.BLOB_STORE_ID || hash(process.env.BLOB_STORE_ID) !== storeHash ||
      !(Number(until)>Date.now()) || ![tokenHash,fingerprint,signingKey].every(x=>hex.test(x)) ||
      req.headers.has('origin') || req.headers.get('content-type') !== 'application/json' ||
      Number(req.headers.get('content-length')) > 250000) return false
  const token=/^Bearer ([A-Za-z0-9_-]{64})$/.exec(req.headers.get('authorization')||'')
  return !!token && timingSafeEqual(Buffer.from(tokenHash),Buffer.from(hash(token[1])))
}

const catalog='music/catalog.json', readers='permissions/readers.json'
const isMedia=(k:string)=>(k.startsWith('music/')&&validSheet.test(k.slice(6)))||validAudio.test(k)
type Row={key:string,size:number,etag:string}
const identify=(r:Row)=>hash(JSON.stringify([r.key,r.size,r.etag]))
const strong=(r:Row)=>!!r.etag && r.etag.trim()===r.etag && !/^(?:W\/|\*)/i.test(r.etag) && !r.etag.includes(',')
const fail=(reason:string):never=>{throw new Error('stop:'+reason)}
const sign=(proof:string)=>createHmac('sha256',signingKey).update(fingerprint).update(proof).digest('hex')
const reply=(data:object,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})

async function source() {
  const data=new Map<string,Row>()
  let cursor:string|undefined
  let total=0, size=0
  for(let i=0;i<12;i++){
    const page=await list({limit:1000,cursor,abortSignal:AbortSignal.timeout(25000)})
    for(const b of page.blobs) {
      total++
      size+=b.size
      const key=b.pathname
      if(!isMedia(key) && key!==catalog && key!==readers)continue
      if(data.has(key))fail('unstable list')
      data.set(key,{key,etag:b.etag,size:b.size})
    }
    if(!page.hasMore) {
      const items=[...data.values()]
      const media=items.filter(r=>isMedia(r.key))
      return {data,media,stats:{total,bytes:size,media:media.length,metadata:items.length-media.length,other:total-data.size,unversioned:items.filter(r=>!strong(r)).length}}
    }
    cursor=page.cursor
    if(!cursor)fail('pagination')
  }
  return fail('incomplete')
}

async function checkCatalog(proof:string,signature:string,remove:boolean) {
  if(typeof proof!=='string'||typeof signature!=='string'||!hex.test(signature)||
      !timingSafeEqual(Buffer.from(signature),Buffer.from(sign(proof))))return fail('invalid proof')
  const allowed:Record<string,string>=JSON.parse(proof)
  if(Object.keys(allowed).length!==1058)return fail('unexpected scope')
  const current=await source()
  const row=current.data.get(catalog)
  if(current.stats.total!==1||!row||!strong(row)||!Object.hasOwn(allowed,identify(row)))return fail('source version changed')
  const [old,live,access]=await Promise.all([
    get(catalog,{access:'private',useCache:false,headers:{'accept-encoding':'identity'}}),
    gcs.get(catalog),gcs.get(readers),
  ])
  if(old?.statusCode!==200||!live||!access)return fail('metadata missing')
  const oldBytes=Buffer.from(await new Response(old.stream).arrayBuffer())
  if(oldBytes.length!==row.size || createHash('md5').update(oldBytes).digest('base64')!==allowed[identify(row)])
    return fail('old catalog changed')
  const settings=await new Response(access.stream).json()
  if(typeof settings.publicRead!=='boolean'||!Array.isArray(settings.readers))return fail('settings')
  const prior=new Map<string,RecordItem|null>(JSON.parse(oldBytes.toString()))
  const active=new Map<string,RecordItem|null>(await new Response(live.stream).json())
  let changes=0, additions=0
  for(const [id,item] of prior) {
    if(!active.has(id))return fail('missing entry')
    const now=active.get(id)
    if(sameData(item,now))continue
    if(!item||!now||item.kind!=='piece'||now.kind!=='piece'||now.revision<=item.revision)return fail('different entry')
    const {recordings: tracks=[], revision: previous, ...priorFields}=item
    const {recordings: updated=[], revision: next,...activeFields}=now
    if(!sameData(priorFields,activeFields))return fail('fields updated')
    if(!tracks.every(t=>updated.some(u=>sameData(t,u))))return fail('tracks updated')
    changes++
    for(const track of updated) {
      if(!validAudio.test(track.key)||!(await gcs.head(track.key)).size)return fail('recording missing')
      if(!tracks.some(t=>t.key===track.key))additions++
    }
  }
  if((await gcs.head(catalog)).etag!==live.blob.etag)return fail('active save')
  if(remove)await del(catalog,{ifMatch:row.etag,abortSignal:AbortSignal.timeout(18000)})
  return reply({oldContentsPreserved:true,changes,additions,removed:remove?1:0,bytes:row.size})
}

export async function POST(req: Request) {
  if(!authorized(req))return new Response(null,{status:404})
  try {
    const {action,proof,signature}=await req.json()
    if(action==='status')return reply((await source()).stats)
    if(action==='compare'||action==='metadata')return await checkCatalog(proof,signature,action==='metadata')
    return reply({error:'unknown action'},400)
  }catch(error){
    const name=error instanceof Error ? error.name : ''
    const message=error instanceof Error ? error.message : ''
    const reason=message.startsWith('stop:')?message.slice(5):error instanceof BlobPreconditionFailedError?'version changed':
      error instanceof gcs.BlobNotFoundError?'missing google object':
      /^Blob[A-Za-z]*Error$/.test(name)?name:'request failed'
    return reply({error:reason},409)
  }
}
