// Loaded only by the Node test runner of an explicitly approved check.
// Machine records stay ASCII across Windows PowerShell code pages.
import path from 'node:path'
export default async function* report(source){
  const parents=[]
  for await(const {type,data} of source){
    if(type==='test:start')parents[data.nesting]=data.name
    if(type==='test:stdout'||type==='test:stderr')yield data.message
    if(type==='test:pass'||type==='test:fail'){
      const failed=type==='test:fail'
      const file=data.file&&path.relative(process.cwd(),data.file).replaceAll('\\','/')
      const synthetic=!data.nesting&&data.file&&path.resolve(data.name)===path.resolve(data.file)
      const row=[file,[...parents.slice(0,data.nesting),data.name],data.nesting,
        data.skip?'skipped':data.todo?'todo':data.details?.error?.failureType==='cancelledByParent'?'cancelled':failed?'fail':'pass',
        synthetic?'empty':data.details?.type]
      yield '\n# fugue-case '+Buffer.from(JSON.stringify(row)).toString('base64')+'\n'
      yield (failed?'not ok ':'ok ')+data.name+'\n'
      if(failed)yield String(data.details?.error?.stack||data.details?.error||'')+'\n'
    }
    if(type==='test:summary'&&!data.file)yield '# fugue-counts '+JSON.stringify(data.counts)+'\n'
  }
}
