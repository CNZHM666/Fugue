import {icon} from './ui.js'
import {agentLabel,mark,formatModelName,brandOf} from './agents.js'

function node(tag,cls='',text=''){
  const el=document.createElement(tag)
  el.className=cls
  el.textContent=text
  return el
}
const shift=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n)
const iso=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map(x=>String(x).padStart(2,'0')).join('-')
const short=d=>(d.getMonth()+1)+'/'+d.getDate()
const compact=n=>Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(n)
const usd=n=>n>0&&n<.01?'< $0.01':'$'+n.toFixed(2)
const sum=(rows,k)=>rows.reduce((n,r)=>n+(k==='effective'?((r.fresh||0)+(r.output||0)):(r[k]||0)),0)
const valOf=(r,k)=>k==='effective'?((r.fresh||0)+(r.output||0)):(r[k]||0)
const cost=rows=>sum(rows,'priced')?usd(sum(rows,'cost')):'—'
const unique=(rows,k)=>[...new Set(rows.map(r=>r[k]))].sort()
function button(text,action,on){
  const b=node('button','',text)
  b.type='button'
  b.onclick=action
  if(on!==undefined)b.setAttribute('aria-pressed',String(on))
  return b
}
export function picker(label,opts,value,action,kind=''){
  const trigger=button('',open)
  trigger.className='usagePicker '+kind
  trigger.setAttribute('aria-label',label)
  trigger.setAttribute('aria-expanded','false')
  trigger.setAttribute('aria-haspopup','menu')
  const selected=opts.find(o=>o[0]===value)
  trigger.append(node('span','',selected?.[1]||label),icon('down',13))
  function open(){
    const menu=node('div','usageOptions')
    menu.popover='auto'
    menu.role='menu'
    const list=node('div','usageOptionsList')
    if(opts.length>8){
      const input=node('input')
      input.placeholder=document.documentElement.lang==='en'?'Search':'搜索'
      input.oninput=()=>{
        for(const item of list.children)item.hidden=!item.textContent.toLowerCase().includes(input.value.trim().toLowerCase())
      }
      menu.append(input)
    }
    for(const [v,name,brand] of opts){
      const b=button('',()=>{
        menu.hidePopover()
        trigger.focus({preventScroll:true})
        action(v)
      })
      b.role='menuitemradio'
      b.dataset.value=v
      b.setAttribute('aria-checked',String(v===value))
      if(brand)b.append(mark(brand))
      b.append(node('span','',name))
      if(v===value)b.append(icon('check',14))
      list.append(b)
    }
    menu.append(list)
    document.querySelector('#usagePage').append(menu)
    menu.onkeydown=e=>{
      if(!['ArrowDown','ArrowUp'].includes(e.key))return
      e.preventDefault()
      const items=[...list.children].filter(el=>!el.hidden)
      const i=items.indexOf(document.activeElement)
      items[(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus()
    }
    menu.onbeforetoggle=e=>{
      if(e.newState==='closed'){
        trigger.setAttribute('aria-expanded','false')
        queueMicrotask(()=>menu.remove())
      }
    }
    menu.showPopover()
    trigger.setAttribute('aria-expanded','true')
    const rect=trigger.getBoundingClientRect()
    const above=rect.bottom+menu.offsetHeight+10>innerHeight&&rect.top>innerHeight/2
    menu.style.maxHeight=Math.min(360,above?rect.top-10:innerHeight-rect.bottom-10)+'px'
    menu.style.left=Math.max(8,Math.min(rect.left,innerWidth-menu.offsetWidth-10))+'px'
    menu.style.top=(above?rect.top-menu.offsetHeight-5:rect.bottom+5)+'px'
    const initial=menu.querySelector('input')||menu.querySelector('[aria-checked=true]')||menu.querySelector('button')
    initial?.focus({preventScroll:true})
    if(initial)menu.scrollTop=Math.max(0,initial.offsetTop-menu.clientHeight/2)
  }
  return trigger
}
function tabs(opts,value,action){
  const bar=node('div','usageChoices')
  for(const [key,label] of opts)bar.append(button(label,()=>action(key),key===value))
  return bar
}
function card(parent,label,value,title){
  const c=node('div','statCard')
  c.append(node('strong','',value),node('span','',label))
  if(title)c.title=title
  parent.append(c)
}
function streaks(rows,today){
  const days=new Set(rows.map(r=>+shift(new Date(r.time),0)))
  let last,count=0,best=0,peak=0
  const totals=new Map()
  for(const r of rows){
    const key=+shift(new Date(r.time),0)
    totals.set(key,(totals.get(key)||0)+r.tokens)
    peak=Math.max(peak,totals.get(key))
  }
  for(const day of [...days].sort((a,b)=>a-b)){
    count=+shift(new Date(day),-1)===last?count+1:1
    last=day
    best=Math.max(best,count)
  }
  return {peak,best,current:last>=+shift(today,-1)?count:0}
}

// Every visible account contributes once. Token and cost shares use only reported values.
const colors=['#388b79','#d48354','#7588c7','#b59547','#927ead','#579eb2','#c26981','#809669']
const family=id=>id==='cursor'?'cursoragent':brandOf(id)
function distribution(rows,metric,domains){
  const groups=new Map()
  for(const r of rows){
    const key=family(r.agent)
    if(!groups.has(key)){
      const index=domains.indexOf(key)
      groups.set(key,{key,value:0,calls:0,missing:0,color:colors[index]||'hsl('+(index*137.5%360)+' 40% 54%)'})
    }
    const g=groups.get(key)
    g.value+=valOf(r,metric)
    g.calls+=r.calls
    g.missing+=r.missing
  }
  return [...groups.values()].sort((a,b)=>b.value-a.value||b.calls-a.calls)
}

export function statisticsPanel(section,api,en,breakdown){
  const box=node('div','statsBody')
  section.append(box)
  const t=(zh,english)=>en()?english:zh
  let data,scope="",period=7,agent='',model='',metric='tokens',tokenTypes=false,filtersOpen=false,activity='day',seq=0,from,to,focus
  async function load(initial){
    if(initial){
      if(initial.agent!==undefined)agent=initial.agent
      if(initial.scope!==undefined)scope=initial.scope
      if(initial.model!==undefined)model=initial.model
    }
    const id=++seq
    if(!data)box.replaceChildren(node('p','',t('正在读取…','Loading…')))
    try{
      const result=await api('statistics')
      if(id!==seq)return
      data=result
      draw()
    }catch(e){
      if(id===seq)box.replaceChildren(node('p','',e.message),button(t('重试','Retry'),()=>load()))
    }
  }
  function setFilters(next={}){
    if(next.agent!==undefined)agent=next.agent
    if(next.scope!==undefined)scope=next.scope
    if(next.model!==undefined)model=next.model
    if(data)draw()
    else load()
  }
  function draw(){
    const today=shift(new Date(data.now),0),year=shift(today,-364)
    const history=data.rows.concat(data.older||[]).filter(r=>!scope||scope===r.project)
    const agents=unique(history,'agent')
    if(!agents.includes(agent))agent=''
    const scoped=history.filter(r=>!agent||r.agent===agent)
    const models=unique(scoped,'model').filter(Boolean)
    if(!models.includes(model))model=''
    const rows=model?scoped.filter(r=>r.model===model).map(r=>({...r,calls:r.participations,plans:r.plans+r.extraPlans,subtasks:r.subtasks+r.extraSubs,reviews:r.reviews+r.extraReviews})):scoped
    const first=period?shift(today,1-period):from
    const end=period?today:to
    const range=rows.filter(r=>r.time>=+first&&r.time<+shift(end,1))
    const header=node('div','statHeading usageHeaderRow')
    const times=tabs([[1,t('今天','Today')],[7,t('近 7 天','7 days')],[30,t('近 30 天','30 days')]],period,n=>{period=n;draw()})
    const more=picker(t('更多','More'),[['90',t('近 90 天','90 days')],['365',t('近一年','1 year')],['0',t('自定义','Custom')]],
      String(period),v=>{
        if(v!=='0'){period=Number(v);draw();return}
        const dates=node('form','statPopup statDates')
        dates.popover='auto'
        const fields=[from||shift(today,-6),to||today].map((date,i)=>{
          const input=node('input')
          input.type='date'
          input.required=true
          input.min=iso(year)
          input.max=iso(today)
          input.value=iso(date)
          const label=node('label','',i?t('结束日期','End'):t('开始日期','Start'))
          label.append(input)
          dates.append(label)
          return input
        })
        fields[0].oninput=()=>fields[1].min=fields[0].value
        const apply=node('button','',t('应用','Apply'))
        dates.append(apply)
        dates.onsubmit=e=>{
          e.preventDefault()
          ;[from,to]=fields.map(f=>new Date(f.value+'T00:00:00'))
          period=0
          draw()
        }
        box.append(dates)
        dates.showPopover()
        dates.ontoggle=()=>{if(!dates.matches(':popover-open'))dates.remove()}
      },'timePicker')
    if(!period)more.firstChild.textContent=short(first)+' – '+short(end)
    more.classList.toggle('picked',![1,7,30].includes(period))
    times.append(more)
    const headingTools=node('div','statControls')
    const activeFilters=[scope,agent,model].filter(Boolean).length
    const filterButton=button(t('筛选','Filters')+(activeFilters?' · '+activeFilters:''),()=>{
      filtersOpen=!filtersOpen
      draw()
      box.querySelector('.statFilterButton').focus({preventScroll:true})
    })
    filterButton.className='statFilterButton'
    filterButton.setAttribute('aria-expanded',String(filtersOpen))
    filterButton.setAttribute('aria-controls','statFilters')
    filterButton.prepend(icon('settings',15))
    const exportBtn=button(t('导出 CSV','Export CSV'),()=>{
      const csvRows=[['time','project','agent','model','tokens','effective_tokens','fresh_input','cache_read','output','calls','est_cost_usd']]
      for(const r of range){
        const eff=(r.fresh||0)+(r.output||0)
        csvRows.push([new Date(r.time).toISOString(),r.project||'',r.agent||'',r.model||'',r.tokens||0,eff,r.fresh||0,r.read||0,r.output||0,r.calls||0,(r.cost||0).toFixed(6)])
      }
      const csv='\uFEFF'+csvRows.map(row=>row.map(c=>'"'+String(c).replaceAll('"','""')+'"').join(',')).join('\n')
      const blob=new Blob([csv],{type:'text/csv;charset=utf-8'})
      const a=document.createElement('a')
      a.href=URL.createObjectURL(blob)
      a.download=`fugue-usage-${iso(first)}_${iso(end)}.csv`
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),1000)
    })
    exportBtn.className='statExportBtn'
    exportBtn.disabled=!range.length
    headingTools.append(times,filterButton,exportBtn)
    header.append(node('h2','',t('使用趋势','Usage trends')),headingTools)
    const tools=node('div','statTools')
    const projects=data.projects.map(p=>[p.root,(data.projects.some(q=>q!==p&&q.name===p.name)?p.root:p.name)+(p.root===data.current?t('（当前）',' (current)'):'')])
    tools.append(picker(t('项目','Project'),[['',t('全部项目','All projects')],...projects],scope,v=>{scope=v;draw()},'projectPicker'),
      picker('Agent',[['',t('全部 Agent','All agents')],...agents.map(a=>[a,agentLabel(a),a])],agent,v=>{agent=v;model='';draw()},'agentPicker'),
      picker(t('模型','Model'),[['',t('全部模型','All models')],...models.map(m=>[m,formatModelName(m),scoped.find(r=>r.model===m).agent])],model,v=>{model=v;draw()},'modelPicker'))
    tools.id='statFilters'
    tools.hidden=!filtersOpen
    if(activeFilters){
      const clear=button(t('清除筛选','Reset filters'),()=>{scope=agent=model='';draw()})
      clear.className='resetFilters'
      tools.append(clear)
      filterButton.title=[projects.find(p=>p[0]===scope)?.[1],agent&&agentLabel(agent),model&&formatModelName(model)].filter(Boolean).join(' · ')
    }
    const activeChipRow=node('div','statActiveChips')
    if(scope){
      const label=projects.find(p=>p[0]===scope)?.[1]||scope
      const chip=button('',()=>{scope='';draw()})
      chip.className='filterChip'
      chip.append(node('span','',t('项目：','Project: ')+label),icon('close',12))
      activeChipRow.append(chip)
    }
    if(agent){
      const chip=button('',()=>{agent='';model='';draw()})
      chip.className='filterChip'
      chip.append(node('span','','Agent：'+agentLabel(agent)),icon('close',12))
      activeChipRow.append(chip)
    }
    if(model){
      const chip=button('',()=>{model='';draw()})
      chip.className='filterChip'
      chip.append(node('span','',t('模型：','Model: ')+formatModelName(model)),icon('close',12))
      activeChipRow.append(chip)
    }
    activeChipRow.hidden=!activeChipRow.childElementCount
    const summary=node('div','statStrip statKpiGrid')
    const total=sum(range,'tokens'),effective=sum(range,'effective'),calls=sum(range,'calls'),input=sum(range,'cacheInput')
    const plans=sum(range,'plans'),subs=sum(range,'subtasks'),reviews=sum(range,'reviews')
    card(summary,t('Token 用量','Tokens'),total||!calls?compact(total):'—',t('总计 ','Total ')+total.toLocaleString()+(effective?t(' · 有效消耗（未缓存+输出）',' · Effective (uncached+out) ')+effective.toLocaleString():''))
    card(summary,t('有效消耗','Effective'),effective||!calls?compact(effective):'—',t('未缓存输入 + 输出（真正消耗额度与费用部分）：','Uncached input + output: ')+effective.toLocaleString())
    card(summary,t('缓存命中率','Cache hit rate'),input?Math.round(sum(range,'cacheRead')/input*100)+'%':'—',t('调用 ','Calls ')+calls.toLocaleString()+' · '+[t('规划','Plan')+' '+plans,t('执行','Work')+' '+(calls-plans-subs-reviews),t('复核','Review')+' '+reviews].join(' · '))
    const partial=sum(range,'priced')>0&&(sum(range,'priced')<total||sum(range,'missing'))
    card(summary,t('预估费用','Est. API cost')+(partial?t('（部分）',' (partial)'):''),cost(range))
    const deliveryList=(data.deliveries||[]).filter(d=>d.time>=+first&&d.time<+shift(end,1)&&(!scope||d.project===scope)&&(!agent||d.agent===agent))
    let deliveryStrip=null
    if(deliveryList.length){
      const firstPassCount=deliveryList.filter(d=>d.firstPass).length
      const firstPassPct=Math.round((firstPassCount*100)/deliveryList.length)
      const timed=deliveryList.filter(d=>d.durationMs>0)
      const avgSec=timed.length?Math.round(timed.reduce((n,d)=>n+d.durationMs,0)/timed.length/1000):0
      const avgFmt=avgSec>=60?Math.floor(avgSec/60)+'m '+(avgSec%60)+'s':avgSec?avgSec+'s':'—'
      deliveryStrip=node('div','statDeliveryStrip')
      deliveryStrip.append(
        node('span','',t('交付效率','Delivery efficiency')),
        node('strong','',t(`完成 ${deliveryList.length} 项`,`${deliveryList.length} delivered`)),
        node('span','',t(`首次通过率 ${firstPassPct}%`,`First-pass ${firstPassPct}%`)),
        node('span','',t(`平均耗时 ${avgFmt}`,`Avg ${avgFmt}`)),
      )
    }
    const plot=node('div','statPanel agentUsage')
    const title=node('div','statHeading')
    const domains=[...new Set(unique(data.rows.concat(data.older||[]),'agent').map(family))]
    const groups=distribution(range,metric,domains)
    const amount=sum(range,metric)
    const unit=metric==='cost'?usd:compact
    const labels={tokens:t('总 Tokens','Tokens'),effective:t('有效消耗','Effective'),calls:t('调用','Calls'),cost:t('预估费用','Est. cost')}
    title.append(node('b','',t('Agent 占比','Agent share')),tabs(Object.entries(labels),metric,m=>{metric=m;draw()}))
    plot.append(title)
    const missing=sum(range,'missing')
    const note=metric==='cost'&&partial?t('仅统计有定价的用量','Priced usage only'):
      metric==='tokens'&&missing?t(missing+' 次调用未上报 Token',missing+' calls without tokens'):''
    if(groups.length){
      const split=node('div','agentSplit')
      const donut=node('div','agentDonut')
      donut.setAttribute('aria-hidden','true')
      const ranking=node('div','agentRanking')
      const segments=[]
      let start=0
      for(const g of groups){
        const ratio=amount?g.value/amount*100:0
        if(ratio>0){
          segments.push(g.color+' '+start+'% '+(start+ratio)+'%')
          start+=ratio
        }
        const row=button('',()=>{
          const matching=agents.filter(a=>family(a)===g.key)
          if(matching.length===1){
            agent=agent===matching[0]?'':matching[0]
            model=''
            draw()
          }else if(matching.length>1){
            filtersOpen=true
            draw()
          }
        })
        row.className='agentShare'+(agent&&family(agent)===g.key?' selected':'')
        row.style.setProperty('--series',g.color)
        const label=g.key==='unknown'?t('未知 Agent','Unknown agent'):agentLabel(g.key)
        const value=metric==='cost'?usd(g.value):g.value.toLocaleString()
        const unknown=!g.value&&(metric==='cost'||metric==='tokens'&&g.missing)
        const share=unknown||!amount?'—':ratio&&ratio<.1?'<0.1%':Number(ratio.toFixed(1))+'%'
        row.append(node('i'),mark(g.key),node('span','shareName',label),node('span','shareValue',unknown?'—':value),node('strong','',share))
        row.title=label+' · '+g.calls+t(' 次调用（点击筛选）',' calls (click to filter)')
        ranking.append(row)
      }
      if(segments.length)donut.style.background='conic-gradient('+segments.join(',')+')'
      donut.append(node('strong','',amount?unit(amount):'—'),node('span','',labels[metric]))
      split.append(donut,ranking)
      plot.append(split)
      if(note)plot.append(node('small','statNote',note))
      if(calls){
        const phases=node('div','agentPhases')
        for(const [name,count] of [[t('规划','Planning'),plans],[t('执行','Execution'),calls-plans-subs-reviews],[t('子任务','Subtasks'),subs],[t('复核','Review'),reviews]]){
          const part=node('span','',name)
          part.append(node('strong','',count.toLocaleString()))
          phases.append(part)
        }
        plot.append(phases)
      }
    }
    const trend=node('div','statHeading agentTrend')
    trend.append(node('b','',t('用量趋势','Usage over time')))
    if(metric==='tokens'){
      const toggle=button(tokenTypes?t('按 Agent 查看','Show agents'):t('查看输入与输出','Input and output'),()=>{tokenTypes=!tokenTypes;draw()})
      toggle.className='typeSwitch'
      trend.append(toggle)
    }
    if(groups.length)plot.append(trend)
    const hourly=+first===+end
    const buckets=[]
    for(let date=first;date<=end;){
      const n=hourly?24:1
      for(let i=0;i<n;i++){
        const start=new Date(date)
        start.setHours(i)
        buckets.push({date:start,label:hourly?i+':00':period===365?start.toLocaleString(en()?'en':'zh',{month:'short'}):short(start),items:[]})
      }
      date=period===365?new Date(date.getFullYear(),date.getMonth()+1,1):shift(date,period===90?7:1)
    }
    for(const r of range)buckets.findLast(b=>+b.date<=r.time)?.items.push(r)
    const parts=[['fresh',t('新输入','Input')],['read',t('缓存读取','Cached')],['output',t('输出','Output')],['other',t('未分类','Other')]]
    const legend=node('div','statLegend')
    const types=metric==='tokens'&&tokenTypes
    if(types)for(const [k,label] of parts){
      if(k==='other'&&total===sum(range,'fresh')+sum(range,'output')+sum(range,'read'))continue
      legend.append(node('span',k,label))
    }
    const tip=node('div','statTip')
    function details(items,label){
      return [label,sum(items,'tokens').toLocaleString()+' Tokens',sum(items,'calls')+t(' 次调用',' calls'),cost(items)].join(' · ')
    }
    const graph=node('div','statGraph')
    const max=Math.max(...buckets.map(b=>sum(b.items,metric)))
    for(const ratio of [1,.5,0]){
      const line=node('div','statGrid',max?unit(max*ratio):'')
      line.style.bottom=ratio*100+'%'
      graph.append(line)
    }
    for(const [i,b] of buckets.entries()){
      const next=buckets[i+1]?.date||shift(end,1)
      const label=hourly?b.label:short(b.date)+(+shift(b.date,1)<+next?' – '+short(shift(next,-1)):'')
      const amounts=new Map()
      for(const item of b.items){
        const key=family(item.agent)
        amounts.set(key,(amounts.get(key)||0)+valOf(item,metric))
      }
      const items=groups.filter(g=>amounts.get(g.key)>0)
      const desc=!types&&items.length?label+' · '+items.map(g=>agentLabel(g.key)+' '+unit(amounts.get(g.key))).join(' · '):details(b.items,label)
      const bar=button('',()=>{
        tip.textContent=desc
        tip.hidden=!desc
      })
      bar.className='statBar'
      bar.title=desc
      bar.setAttribute('aria-label',desc)
      bar.onmouseenter=bar.onfocus=()=>{
        tip.textContent=desc
        tip.hidden=!desc
        const rect=bar.getBoundingClientRect(),gRect=graph.getBoundingClientRect()
        const center=rect.left-gRect.left+rect.width/2
        tip.style.left=Math.max(12,Math.min(gRect.width-12,center))+'px'
      }
      bar.onmouseleave=bar.onblur=()=>{tip.textContent='';tip.hidden=true}
      let remaining=sum(b.items,metric)
      if(!types)for(const g of items){
        const fill=node('i')
        fill.style.setProperty('--series',g.color)
        fill.style.height=amounts.get(g.key)/max*100+'%'
        bar.append(fill)
      }
      else for(const [k] of parts){
        const val=k==='other'?remaining:sum(b.items,k)
        remaining-=val
        if(val>0){
          const fill=node('i',k)
          fill.style.height=val/max*100+'%'
          bar.append(fill)
        }
      }
      if(i%Math.ceil(buckets.length/7)===0)bar.append(node('small','',b.label))
      graph.append(bar)
    }
    if(!max)graph.append(node('span','statEmpty',metric==='cost'&&calls?t('暂无可估算费用','No pricing available'):metric==='tokens'&&missing?t('尚无 Token 读数，可查看调用次数','No token reports. See calls instead.'):t('暂无用量','No usage')))
    if(types&&groups.length)plot.append(legend)
    tip.hidden=true
    graph.append(tip)
    plot.append(graph)

    const panel=node('div','statPanel')
    const heading=node('div','statHeading')
    heading.append(node('b','',t('近一年活动','Past year')),tabs([['day',t('每天','Daily')],['week',t('每周','Weekly')],['total',t('累计','Total')]],activity,a=>{activity=a;focus=null;draw()}))
    panel.append(heading)
    focus=null
    const days=Array.from({length:365},(_,i)=>({date:shift(year,i),items:[]}))
    const byDate=new Map(days.map(d=>[+d.date,d]))
    for(const r of rows)byDate.get(+shift(new Date(r.time),0))?.items.push(r)
    const offset=(year.getDay()+6)%7
    const weeks=Math.ceil((days.length+offset)/7)
    const calendar=node('div','statCalendar')
    const matrix=node('div','statMatrix '+activity)
    matrix.style.gridTemplateColumns='repeat('+weeks+',1fr)'
    const months=node('div','statMonths')
    const info=node('div','statInfo')
    const daily=activity==='day'
    const list=daily?days:Array.from({length:weeks},(_,i)=>{
      const group=days.slice(Math.max(0,i*7-offset),i*7-offset+7)
      return {date:group[0].date,items:group.flatMap(d=>d.items),end:group.at(-1).date}
    })
    let running=0
    const values=list.map(d=>{
      const n=sum(d.items,'tokens')
      running+=n
      return activity==='total'?running:n
    })
    const peak=Math.max(...values)
    const points=[]
    for(const [i,d] of list.entries()){
      const v=values[i],ratio=peak?v/peak:0
      const desc=activity==='total'?iso(d.end)+' · '+v.toLocaleString()+' Tokens':details(d.items,iso(d.date)+(daily?'':' – '+short(d.end)))
      const cell=button('',()=>{focus=focus===i?null:i;info.textContent=focus===null?'':desc})
      cell.className='statCell'
      cell.setAttribute('aria-label',desc)
      cell.onmouseenter=cell.onfocus=()=>{info.textContent=desc}
      cell.onmouseleave=cell.onblur=()=>{info.textContent=info.dataset.selected||''}
      cell.addEventListener('click',()=>{info.dataset.selected=info.textContent})
      if(daily){
        if(!i)cell.style.gridRowStart=offset+1
        cell.dataset.level=v?Math.ceil(Math.sqrt(ratio)*5):0
      }else if(activity==='week'){
        const fill=node('i')
        fill.style.height=ratio*100+'%'
        cell.append(fill)
      }else points.push((i+.5)+','+(100-ratio*96))
      matrix.append(cell)
    }
    if(points.length){
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
      svg.setAttribute('viewBox','0 0 '+weeks+' 102')
      svg.setAttribute('preserveAspectRatio','none')
      const line=document.createElementNS(svg.namespaceURI,'polyline')
      line.setAttribute('points',points.join(' '))
      line.setAttribute('vector-effect','non-scaling-stroke')
      svg.append(line)
      matrix.append(svg)
    }
    for(const [i,d] of days.entries())if(d.date.getDate()===1){
      const month=node('span','',d.date.toLocaleString(en()?'en':'zh',{month:'short'}))
      month.style.left=Math.min(96,Math.floor((i+offset)/7)/weeks*100)+'%'
      months.append(month)
    }
    calendar.append(matrix,months)
    panel.append(calendar,info)
    const stats=node('div','statStrip statHistory')
    const {peak:high,best,current}=streaks(rows,today)
    const secs=Math.round(rows.reduce((n,r)=>Math.max(n,r.longest),0)/1000)
    const duration=secs>=3600?Math.floor(secs/3600)+'h '+Math.floor(secs%3600/60)+'m':secs>=60?Math.floor(secs/60)+'m '+secs%60+'s':secs?secs+'s':'—'
    card(stats,t('累计 Token','Lifetime tokens'),compact(sum(rows,'tokens')))
    card(stats,t('单日峰值','Peak tokens'),compact(high))
    card(stats,t('最长任务用时','Longest task'),duration)
    card(stats,t('最长连续','Best streak'),best+t(' 天',' d'))
    card(stats,t('当前连续','Current streak'),current+t(' 天',' d'))
    panel.append(stats)
    box.replaceChildren(header,tools,activeChipRow,summary,...(deliveryStrip?[deliveryStrip]:[]),plot,panel,...breakdown(range,total,data.projects,{agent,model,start:+first,end:+shift(end,1)}))
  }
  return {load,setFilters}
}
