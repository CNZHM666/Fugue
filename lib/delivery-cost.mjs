import {learnable,classifyError,describe,deliveryClass} from './routing.mjs'

// Full-delivery observations stay separate from per-call observations. No
// guessed division of a batch between planning, execution, retries and review.
export function deliveryHistory(runs,plans=[]){
  const out={}
  const byId=new Map(plans.filter(p=>p.planId).map(p=>[p.planId,p]))
  const usedPlans=new Set()
  for(const r of [...runs].sort((a,b)=>b.created-a.created).slice(0,120)){
    const ok=['completed','merged'].includes(r.status)
    const pending=r.status==='review_ready'
    if(r.restored||r.undone||r.quotaWait||r.conflict||r.buildBlocked||r.approval||classifyError(r.error)||
       /等待额度|网络|登录|权限|审批|超时|timeout|connection|quota|rate limit/i.test(r.error||''))continue
    if(!ok&&!pending&&!['failed','blocked'].includes(r.status))continue
    const steps=r.steps||[]
    const work=steps.filter(s=>!s.review)
    if(!work.length||work.some(s=>s.readOnly)||!work[0].goal||steps.some(s=>s.goal!==work[0].goal)||
       r.dynamicSubtasks?.length||r.direct||r.interactive||r.budgetStart)continue
    const ids=[...new Set(steps.flatMap(s=>s.planIds||[]))]
    if(ids.some(id=>usedPlans.has(id)||!byId.has(id)))continue
    const turns=(r.snapshots||[]).filter(t=>t.kind!=='compaction')
    // A paid, unsuccessful attempt still contributes to the cost of a
    // recovered delivery. Never turn that attempt into a quality win.
    const recovered=(t,i)=>(ok||pending)&&i<turns.length-1&&
      (t.failureSource==='permission'||!t.failureSource&&['unverified','blocked'].includes(t.outcome))&&
      turns.slice(i+1).some(next=>next.index===t.index&&next.outcome==='ok'&&learnable(next))
    const corrected=t=>(ok||pending)&&t.validationCorrection?.tree&&t.validationCorrection.tree===t.tree
    if(!turns.length||turns.some((t,i)=>!t.outcome||!learnable(t)&&!recovered(t,i)&&!corrected(t)||
        t.kind==='followup'||t.kind==='supplement'))continue
    const all=[...ids.map(id=>byId.get(id)),...turns]
    const {agent}=all[0]
    const model=all[0].model||all[0].meter?.[0]?.model
    if(!agent||!model||all.some(t=>t.agent!==agent||(t.model||t.meter?.[0]?.model)!==model||
      t.meter?.some(m=>m.model&&m.model!==model)))continue
    // Every call must belong to exactly one sample. Skip partial windows.
    let start=0
    const samples=[]
    for(const [i,t] of all.entries()){
      const c=t.quotaCost
      if(!c)continue
      if((c.calls??1)!==i-start+1)break
      samples.push(c)
      start=i+1
    }
    if(start!==all.length||!samples.length||samples.some(c=>c.group!==samples[0].group))continue
    const first=work[0],title=first.node?.title||first.goalTitle||''
    const {level,domain}=describe(title,{...first.routing,title})
    const shape=deliveryClass(title,domain,level,work.length,steps.some(s=>s.review),ids.some(id=>byId.get(id).planning))
    const key=JSON.stringify([agent,model,shape,samples[0].group||''])
    for(const win of ['weekly','5h']){
      const values=samples.map(c=>c.windows?.[win]?.points)
      if(values.some(v=>!Number.isFinite(v)||v<0||v>100))continue
      const points=values.reduce((a,b)=>a+b,0)
      if(points>100)continue
      const bucket=out[key]??={}
      const stat=bucket[win]??={count:0,wins:0,positive:0,points:0,calls:0}
      if(stat.count>=24)continue
      stat.count++
      if(ok)stat.wins++
      if(pending){
        stat.pending=(stat.pending||0)+1
        stat.pendingPoints=(stat.pendingPoints||0)+points
      }
      if(points>0)stat.positive++
      stat.points+=points
      stat.calls+=all.length
      for(const id of ids)usedPlans.add(id)
    }
  }
  return out
}
