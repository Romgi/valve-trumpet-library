import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { list, del, BlobPreconditionFailedError } from '@vercel/blob'
import { snapshot } from '@/app/migrateStorage'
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

async function verify() {
  const snap=await snapshot()
  if(snap.stats.fingerprint!==fingerprint || snap.stats.files!==1057 || snap.stats.bytes!==852624246 || snap.stats.missing)
    return fail('snapshot changed')
  const before=await source()
  if(before.media.length!==snap.files.length || before.stats.unversioned || !before.data.has(catalog))return fail('source versions')
  const digests:string[]=[]
  while(digests.length<snap.files.length){
    const receipt=await gcs.get('migration/'+fingerprint+'/'+digests.length+'.json')
    if(!receipt)return fail('receipt')
    const values=await new Response(receipt.stream).json()
    if(!Array.isArray(values)||values.length!==Math.min(100,snap.files.length-digests.length)||
      !values.every(d=>typeof d==='string'&&/^[A-Za-z0-9+/]{22}==$/.test(d)))return fail('receipt format')
    digests.push(...values)
  }
  const proof:Record<string,string>={}
  for(let i=0;i<snap.files.length;i+=12) {
    await Promise.all(snap.files.slice(i,i+12).map(async (item,j)=>{
      const original=before.data.get(item.key)
      if(!original || identify(item)!==identify(original))return fail('original changed')
      const g=await gcs.head(item.key)
      if(g.size!==item.size || g.md5Hash!==digests[i+j])return fail('google mismatch')
      proof[identify(original)]=digests[i+j]
    }))
  }
  const same:Record<string,boolean>={}
  for(const [key,bytes] of [[catalog,snap.catalogBytes],[readers,snap.settingsBytes]] as const){
    const google=await gcs.get(key)
    if(!google)return fail('missing live metadata')
    const original=before.data.get(key)
    const match=Buffer.from(await new Response(google.stream).arrayBuffer()).equals(bytes)
    same[key===catalog?'catalog':'access']=match
    if(!match)return fail(key===catalog?'catalog updated':'access updated')
    if(original) {
      if(original.size!==bytes.byteLength)return fail('metadata size')
      proof[identify(original)]=createHash('md5').update(bytes).digest('base64')
    }
  }
  if((await snapshot()).stats.fingerprint!==fingerprint)return fail('source changed')
  const serialized=JSON.stringify(proof)
  return reply({verified:snap.files.length,bytes:snap.stats.bytes,same,source:before.stats,proof:serialized,signature:sign(serialized)})
}

async function retire(proof:string,signature:string,metadata:boolean) {
  if(typeof proof!=='string'||typeof signature!=='string'||!hex.test(signature)||
      !timingSafeEqual(Buffer.from(signature),Buffer.from(sign(proof))))return fail('invalid proof')
  const allowed:Record<string,string>=JSON.parse(proof)
  if(![1058,1059].includes(Object.keys(allowed).length))return fail('unexpected scope')
  const current=await source()
  const matches=(r:Row)=>strong(r)&&Object.hasOwn(allowed,identify(r))
  if([...current.data.values()].some(r=>!matches(r)))return fail('source version changed')
  if(metadata && current.media.length)return fail('media remains')
  const batch:Row[]=metadata?[catalog,readers].flatMap(k=>current.data.has(k)?[current.data.get(k)!]:[]):current.media.slice(0,100)
  // Recheck the exact destination just before each group of conditional deletes.
  const n=metadata?1:4
  let removed=0,bytes=0
  for(let i=0;i<batch.length;i+=n) {
    const rows=batch.slice(i,i+n)
    await Promise.all(rows.map(async row=>{
      if(!matches(row) || !isMedia(row.key)&&row.key!==catalog&&row.key!==readers)return fail('scope')
      const g=await gcs.head(row.key)
      if(g.md5Hash!==allowed[identify(row)]||g.size!==row.size)return fail('destination changed')
    }))
    if(!(Number(until)>Date.now()))return fail('expired')
    await Promise.all(rows.map(async row=>{
      await del(row.key,{ifMatch:row.etag,abortSignal:AbortSignal.timeout(18000)})
      removed++
      bytes+=row.size
    }))
    if(!metadata)await new Promise(r=>setTimeout(r,225))
  }
  return reply({removed,bytes,prior:current.stats})
}

export async function POST(req: Request) {
  if(!authorized(req))return new Response(null,{status:404})
  try {
    const {action,proof,signature}=await req.json()
    if(action==='status')return reply((await source()).stats)
    if(action==='verify')return await verify()
    if(action==='media'||action==='metadata')return await retire(proof,signature,action==='metadata')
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
