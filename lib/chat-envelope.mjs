// Share delimiter detection between streaming previews and final decoding.
// A marker inside a Markdown example is content, never a task proposal.
const delimiter=':::fugue'
export function replyMarker(text){
  if(!text.includes(delimiter))return null
  let offset=0,fence
  for(const line of text.split('\n')){
    const start=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if(fence){
      if(start?.[0]===fence[0]&&start.length>=fence.length&&line.trim()===start)fence=null
    }else if(start)fence=start
    else{
      const pos=line.trimEnd().length-delimiter.length
      if(pos>=0&&line.startsWith(delimiter,pos))
        return {index:offset+pos,end:offset+line.length,inline:!!line.slice(0,pos).trim()}
    }
    offset+=line.length+1
  }
  return null
}

export function previewText(text){
  const marker=replyMarker(text)
  if(marker)return text.slice(0,marker.index).trimEnd()
  for(let i=delimiter.length-1;i>0;i--)
    if(text.endsWith(delimiter.slice(0,i)))return text.slice(0,-i).trimEnd()
  return text.trimEnd()
}
