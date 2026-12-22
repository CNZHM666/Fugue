addEventListener('message', async e=>{
  if(e.source!==parent)return
  try{
    const {source,dark}=e.data
    if(source.length>32000||/%%\s*\{|^\s*---|<\s*(?:script|iframe|img)|^\s*click\s/im.test(source))throw Error()
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:dark?'dark':'neutral',
      fontFamily:'system-ui, sans-serif',htmlLabels:false,flowchart:{htmlLabels:false},maxEdges:350,suppressErrorRendering:true})
    const result=await mermaid.render('diagram',source)
    parent.postMessage(result.svg,'*')
  }catch{parent.postMessage(null,'*')}
},{once:true})
