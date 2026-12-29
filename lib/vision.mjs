import fs from 'node:fs'

export {supportsVision,imageReason} from './capabilities.mjs'

export function reportedVision(m){
  const flag=m?.vision??m?.supportsImages??m?.supports_images??m?.capabilities?.input?.image
  if(typeof flag==='boolean')return {vision:flag}
  const types=m?.input_modalities??m?.inputModalities??m?.modalities?.input??m?.input
  if(!Array.isArray(types)||!types.length||!types.every(t=>typeof t==='string'))return {}
  if(types.some(t=>t.toLowerCase()==='image'))return {vision:true}
  return types.every(t=>/^(text|audio|video|pdf)$/i.test(t))?{vision:false}:{}
}

// Some CLIs return exit code 0 even when the provider replaced an image with a notice.
export function imageFailure(text){
  return /^\s*FUGUE_IMAGE_UNAVAILABLE\b/i.test(text)||
    /^\s*I (?:cannot|can't|am unable to) (?:read|view|see|access|process)[^\n]{0,220}model does not support image/i.test(text)
}

export function claudeInput(prompt,blocks){
  const content=[{type:'text',text:prompt},...blocks.map(({mimeType,data})=>({
    type:'image',source:{type:'base64',media_type:mimeType,data}
  }))]
  return JSON.stringify({type:'user',message:{role:'user',content}})+'\n'
}

export function imageBlocks(images){
  let total=0
  for(const file of images){
    const st=fs.lstatSync(file)
    if(!st.isFile()||st.size>8*1024*1024||(total+=st.size)>20*1024*1024)
      throw Error('内嵌图片单张最多 8 MiB，合计最多 20 MiB，请压缩后重试。')
  }
  return images.map(file=>({type:'image',mimeType:/\.png$/i.test(file)?'image/png':'image/jpeg',
    data:fs.readFileSync(file,'base64')}))
}
