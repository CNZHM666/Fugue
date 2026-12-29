addEventListener('message', async e=>{
  if(e.source!==parent)return
  try{
    const {source,dark}=e.data
    if(source.length>32000||/%%\s*\{|^\s*---|<\s*(?:script|iframe|img)|^\s*click\s/im.test(source))throw Error()
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:dark?'dark':'neutral',
      fontFamily:'system-ui, sans-serif',htmlLabels:false,themeVariables:{fontSize:'15px'},flowchart:{htmlLabels:false,nodeSpacing:46,rankSpacing:62,padding:16,diagramPadding:22,curve:'basis',useMaxWidth:false},maxEdges:350,suppressErrorRendering:true})
    const result=await mermaid.render('diagram',source)
    parent.postMessage(result.svg,'*')
  }catch{parent.postMessage(null,'*')}
},{once:true})
