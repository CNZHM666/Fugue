import {icon} from './ui.js'
import {usageCsv} from './diagnostics.js'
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
  trigger.title=selected?.[1]||label
  trigger.classList.toggle('picked',!!value)
  trigger.append(node('span','',trigger.title),icon('down',13))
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
    for(const [v,name,brand,hint] of opts){
      const b=button('',()=>{
        menu.hidePopover()
        trigger.focus({preventScroll:true})
        action(v)
      })
      b.role='menuitemradio'
      b.dataset.value=v
      b.setAttribute('aria-checked',String(v===value))
      if(brand)b.append(mark(brand))
      const text=node('span','optionText',name)
      if(hint)text.append(node('small','',hint))
      b.append(text)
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
// Every visible account contributes once. Token and cost shares use only reported values.
const colors=['#388b79','#d48354','#7588c7','#b59547','#927ead','#579eb2','#c26981','#809669']
// Group past logins by provider for charts. Account filtering still uses the original record.
const family=id=>{
  const key=id.replace(/^历史登录 · /,'')
  return key==='cursor'?'cursoragent':brandOf(key)
}
function distribution(rows,metric,domains,account=false){
  const groups=new Map()
  for(const r of rows){
    const key=account?r.agent:family(r.agent)
    if(!groups.has(key)){
      const index=domains.indexOf(family(r.agent))
      groups.set(key,{key,value:0,calls:0,missing:0,color:colors[index]||'hsl('+(index*137.5%360)+' 40% 54%)'})
    }
    const g=groups.get(key)
    g.value+=valOf(r,metric)
    g.calls+=r.calls
    g.missing+=r.missing
  }
  return [...groups.values()].sort((a,b)=>b.value-a.value||b.calls-a.calls)
}

// Account identities come from the same confirmed profiles shown in account management.
// Historical records remain distinct, even if the CLI profile has been reused.
function directoryFor(resources,records,t){
  const known=new Map(),accounts=[]
  const ids=new Set(records.map(r=>r.agent))
  function add(id,keys,brand,name,hint=''){
    const item={id,keys,brand,name,hint}
    accounts.push(item)
    for(const key of keys)known.set(key,item)
  }
  for(const r of resources){
    const keys=r.profiles?.map(p=>p.agent)||[r.agent]
    if(!keys.some(k=>ids.has(k))&&!r.verifiedAccount&&!r.email&&!r.available&&!r.custom)continue
    const brand=r.protocol||family(r.agent), email=(r.email||r.identity||'').trim()
    const name=r.nickname || email || agentLabel(r.agent).replace(/^(.+) · \1( \d+)$/,'$1$2')
    add(r.agent,keys,brand,name,r.nickname && email ? email : '')
  }
  for(const id of ids){
    if(known.has(id))continue
    const brand=family(id),historical=id.startsWith('历史登录 · ')
    const label=historical ? t('历史登录','Past login')+' · '+agentLabel(id.replace(/^历史登录 · /,'')) : agentLabel(id)
    add(id,[id],brand,label)
  }
  return {known,accounts}
}

function activityMap({rows,year,today,metric,unit,t,english,selectedDate,select}){
  const daily=new Map()
  for(const row of rows){
    if(row.time<+year)continue
    const key=iso(new Date(row.time))
    daily.set(key,(daily.get(key)||0)+valOf(row,metric))
  }
  const active=[...daily.values()].filter(n=>n>0)
  const peak=Math.max(0,...active)
  const wrap=node('section','statPanel activityPanel')
  const title=node('div','statHeading')
  const caption=node('strong','',t('近一年','Last year'))
  const live=node('span','heatReading')
  const baseline=active.length+t(' 天有用量',' active days')
  live.textContent=baseline
  const key=node('div','heatKey')
  key.append(t('少','Less'))
  for(let level=0;level<5;level++)key.append(node('i','heat'+level))
  key.append(t('多','More'))
  title.append(caption,live,key)
  const scroll=node('div','activityWindow')
  const grid=node('div','activityGrid')
  const offset=(year.getDay()+6)%7
  const days=[]
  let lastMonth=-4
  for(let d=year,i=0;d<=today;d=shift(d,1),i++){
    const column=Math.floor((i+offset)/7)+1
    if((i===0&&d.getDate()<=10||d.getDate()===1)&&column-lastMonth>=3&&column<=51){
      const month=node('small','',d.toLocaleDateString(english?'en':'zh',{month:'short'}))
      month.style.gridColumn=String(column)
      grid.append(month)
      lastMonth=column
    }
    const v=daily.get(iso(d))||0
    const level=v?Math.ceil(4*Math.sqrt(v/peak)):0
    const chosen=+d===+selectedDate
    const day=button('',()=>select(chosen?null:d),chosen)
    day.className='heatDay heat'+level
    day.dataset.date=iso(d)
    day.style.gridColumn=String(column)
    day.style.gridRow=String((i+offset)%7+2)
    day.tabIndex=chosen||(!selectedDate&&+d===+today)?0:-1
    const value=metric==='cost' ? unit(v) : v.toLocaleString()
    const desc=iso(d)+' · '+value+({tokens:' Tokens',effective:t(' 有效 Token',' effective tokens'),calls:t(' 次调用',' calls'),cost:''})[metric]
    day.title=desc
    day.setAttribute('aria-label',desc)
    day.onmouseenter=day.onfocus=()=>{live.textContent=desc}
    day.onmouseleave=day.onblur=()=>{live.textContent=baseline}
    day.onkeydown=e=>{
      const step=({ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1})[e.key]
      if(!step)return
      e.preventDefault()
      const next=days[i+step]
      if(next){day.tabIndex=-1;next.tabIndex=0;next.focus()}
    }
    days.push(day)
    grid.append(day)
  }
  scroll.append(grid)
  wrap.append(title,scroll)
  return wrap
}

export function statisticsPanel(section,api,en,breakdown,resources){
  const box=node('div','statsBody')
  section.append(box)
  const t=(zh,english)=>en()?english:zh
  let data,scope='',period=7,agent='',provider='',model='',metric='tokens',tokenTypes=false,detail='agent',seq=0,from,to
  let selectedDate,identitySnapshot
  const identities=()=>JSON.stringify(resources().map(r=>[r.agent,r.nickname,r.email,r.identity,r.available,r.login,r.aliases,agentLabel(r.agent)]))
  function resume(){
    if(!data||identitySnapshot!==identities()||iso(new Date(data.now))!==iso(new Date()))return load()
  }
  async function load(initial){
    if(initial){
      if(initial.agent!==undefined){agent=initial.agent;provider=family(agent);selectedDate=null}
      if(initial.scope!==undefined)scope=initial.scope
      if(initial.model!==undefined)model=initial.model
    }
    const id=++seq
    if(!data)box.replaceChildren(node('p','',t('正在读取…','Loading…')))
    try{
      const result=await api('statistics')
      if(id!==seq)return
      data=result
      identitySnapshot=identities()
      draw()
    }catch(e){
      if(id===seq)box.replaceChildren(node('p','',e.message),button(t('重试','Retry'),()=>load()))
    }
  }
  function draw(){
    const today=shift(new Date(data.now),0),year=shift(today,-364)
    const all=data.rows.concat(data.older||[])
    const {known,accounts}=directoryFor(resources(),all,t)
    const providers=[...new Set(accounts.map(a=>a.brand))]
    if(provider&&!providers.includes(provider))provider=''
    const selected=known.get(agent)
    if(selected)agent=selected.id
    const visible=accounts.filter(a=>!provider||a.brand===provider)
    const accepted=agent ? (selected?.keys||[agent]) : provider ? visible.flatMap(a=>a.keys) : null
    const keys=accepted&&new Set(accepted)
    const scoped=all.filter(r=>(!scope||scope===r.project)&&(!keys||keys.has(r.agent)))
      .map(r=>({...r,agent:known.get(r.agent).id,accountLabel:known.get(r.agent).name}))
    const models=unique(scoped,'model').filter(Boolean)
    if(model&&!models.includes(model))models.unshift(model)
    const rows=model?scoped.filter(r=>r.model===model).map(r=>({...r,calls:r.participations??r.calls})):scoped
    const first=selectedDate||(period?shift(today,1-period):from)
    const end=selectedDate||(period?today:to)
    const range=rows.filter(r=>r.time>=+first&&r.time<+shift(end,1))
    const header=node('div','statHeading usageHeaderRow')
    const more=picker(t('时间范围','Date range'),[
      ['1',t('今天','Today')],['7',t('近 7 天','7 days')],['30',t('近 30 天','30 days')],
      ['90',t('近 90 天','90 days')],['365',t('近一年','1 year')],['0',t('自定义','Custom')]],
      String(period),v=>{
        if(v!=='0'){period=Number(v);selectedDate=null;draw();return}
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
        fields[1].min=fields[0].value
        fields[0].oninput=()=>{fields[1].min=fields[0].value||iso(year)}
        const apply=node('button','',t('应用','Apply'))
        dates.append(apply)
        dates.onsubmit=e=>{
          e.preventDefault()
          ;[from,to]=fields.map(f=>new Date(f.value+'T00:00:00'))
          period=0
          selectedDate=null
          draw()
        }
        box.append(dates)
        dates.showPopover()
        dates.ontoggle=()=>{if(!dates.matches(':popover-open'))dates.remove()}
      },'timePicker')
    if(selectedDate)more.firstChild.textContent=iso(selectedDate)
    else if(!period)more.firstChild.textContent=short(from)+' – '+short(to)
    const headingTools=node('div','statControls')
    const activeFilters=[scope,provider,agent,model].filter(Boolean).length
    const exportBtn=button(t('导出 CSV','Export CSV'),()=>{
      const csv=usageCsv(range)
      const blob=new Blob([csv],{type:'text/csv;charset=utf-8'})
      const a=document.createElement('a')
      a.href=URL.createObjectURL(blob)
      a.download=`fugue-usage-${iso(first)}_${iso(end)}.csv`
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),1000)
    })
    exportBtn.className='statExportBtn'
    exportBtn.disabled=!range.length
    exportBtn.title=exportBtn.textContent
    exportBtn.setAttribute('aria-label',exportBtn.title)
    exportBtn.replaceChildren(icon('download',16))
    headingTools.append(more)
    if(selectedDate){
      const reset=button('',()=>{selectedDate=null;draw()})
      reset.className='dayReset'
      reset.title=t('返回所选时间范围','Return to previous range')
      reset.setAttribute('aria-label',reset.title)
      reset.append(icon('close',13))
      headingTools.append(reset)
    }
    headingTools.append(exportBtn)
    header.append(node('h2','',t('使用趋势','Usage trends')),headingTools)
    const tools=node('div','statTools')
    const projects=data.projects.map(p=>[p.root,(data.projects.some(q=>q!==p&&q.name===p.name)?p.root:p.name)+(p.root===data.current?t('（当前）',' (current)'):'')])
    const accountOptions=visible.map(a=>[a.id,a.name,a.brand,a.hint || (a.name!==agentLabel(a.brand)&&!provider ? agentLabel(a.brand) : '')])
    if(agent&&!selected)accountOptions.unshift([agent,agentLabel(agent),family(agent)])
    const selectProvider=v=>{
      provider=v
      if(v&&known.get(agent)?.brand!==v)agent=''
      model=''
      draw()
    }
    tools.append(
      picker(t('项目','Project'),[['',t('全部项目','All projects')],...projects],scope,v=>{scope=v;draw()},'projectPicker'),
      picker('Agent',[['',t('全部 Agent','All agents')],...providers.map(id=>[id,agentLabel(id),id])],provider,selectProvider,'agentPicker'),
      picker(t('账号','Account'),[['',t('全部账号','All accounts')],...accountOptions],agent,v=>{agent=v;model='';draw()},'accountPickerBtn'),
      picker(t('模型','Model'),[['',t('全部模型','All models')],...models.map(m=>[m,formatModelName(m),scoped.find(r=>r.model===m)?.agent])],model,v=>{model=v;draw()},'modelPicker'))
    tools.id='statFilters'
    if(activeFilters){
      const clear=button(t('清除筛选','Reset'),()=>{scope=provider=agent=model='';draw()})
      clear.className='resetFilters'
      tools.append(clear)
    }
    const summary=node('div','statStrip')
    const total=sum(range,'tokens'),effective=sum(range,'effective'),calls=sum(range,'calls'),input=sum(range,'cacheInput')
    const partial=sum(range,'priced')>0&&(sum(range,'priced')<total||sum(range,'missing'))
    const plot=node('section','statPanel agentUsage')
    const domains=[...new Set(unique(all,'agent').map(family))]
    const groups=distribution(range,metric,domains)
    const amount=sum(range,metric)
    const unit=metric==='cost'?usd:compact
    const missing=sum(range,'missing')
    const values=[
      ['tokens',t('Token 用量','Tokens'),total||!calls?compact(total):'—',total.toLocaleString()],
      ['effective',t('有效消耗','Effective'),effective||!calls?compact(effective):'—',
        t('未缓存输入与输出','Uncached input and output')+' · '+effective.toLocaleString()],
      ['calls',t('调用次数','Calls'),compact(calls),calls.toLocaleString()],
      ['cost',t('预估费用','Est. cost')+(partial?t(' · 部分',' · partial'):''),cost(range),partial?t('仅含有定价的用量','Priced usage only'):cost(range)]
    ]
    for(const [key,label,value,hint] of values){
      const card=button('',()=>{
        metric=key
        draw()
        box.querySelector('.statCard[aria-pressed=true]').focus({preventScroll:true})
      },key===metric)
      card.className='statCard'
      card.dataset.metric=key
      card.title=hint
      card.append(node('span','',label),node('strong','',value))
      summary.append(card)
    }
    plot.append(summary)
    function rank(entries,byAccount=false){
      const ranking=node('div','agentRanking')
      for(const g of entries){
        const ratio=amount?g.value/amount*100:0
        const identity=byAccount&&known.get(g.key)
        const label=identity?.name||(g.key==='unknown'?t('未知 Agent','Unknown agent'):agentLabel(g.key))
        const unknown=!g.value&&(metric==='cost'||(metric==='tokens'||metric==='effective')&&g.missing)
        const value=metric==='cost'?usd(g.value):g.value.toLocaleString()
        const share=unknown||!amount?'—':ratio&&ratio<.1?'<0.1%':Number(ratio.toFixed(1))+'%'
        const picked=(byAccount?agent:provider)===g.key
        const row=button('',()=>{
          if(byAccount){agent=picked?'':g.key;draw()}
          else selectProvider(picked?'':g.key)
        })
        row.className=byAccount?'accountShare':'agentShare'
        row.title=picked?(byAccount?t('查看全部账号','Show all accounts'):t('查看全部 Agent','Show all agents')):t('只看 ','Show only ')+label
        row.style.setProperty('--series',g.color)
        row.append(node('i'),mark(identity?.brand||g.key),node('span','shareName',label),node('span','shareValue',unknown?'—':value),node('strong','',share))
        ranking.append(row)
      }
      return ranking
    }
    const trend=node('div','statHeading agentTrend')
    const note=metric==='cost'&&partial?t('仅统计有定价的用量','Priced usage only'):
      ['tokens','effective'].includes(metric)&&missing?t(missing+' 次调用未上报 Token',missing+' calls without tokens'):''
    if(note)trend.append(node('span','statNote',note))
    if(metric==='tokens'&&input){
      const rate=Math.round(sum(range,'cacheRead')/input*100)
      trend.append(node('span','cacheRate',t('缓存命中率','Cache hit rate')+' '+rate+'%'))
    }
    if(metric==='tokens'&&total){
      const toggle=button(tokenTypes?t('按 Agent 查看','Show agents'):t('输入与输出','Input and output'),()=>{tokenTypes=!tokenTypes;draw()},tokenTypes)
      toggle.className='typeSwitch'
      toggle.append(icon('right',13))
      trend.append(toggle)
    }
    const hourly=+first===+end
    const buckets=[]
    for(let date=first;date<=end;){
      const n=hourly?24:1
      for(let i=0;i<n;i++){
        const start=new Date(date)
        start.setHours(i)
        buckets.push({date:start,label:hourly?i+':00':period===365?start.toLocaleString(en()?'en':'zh',{month:'short'}):short(start),items:[]})
      }
      date=!hourly&&period===365?new Date(date.getFullYear(),date.getMonth()+1,1):shift(date,period===90?7:1)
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
    const max=Math.max(0,...buckets.map(b=>sum(b.items,metric)))
    for(const ratio of [1,.5,0]){
      if(metric==='calls' && !Number.isInteger(max*ratio))continue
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
      const desc=types?label+' · '+parts.filter(([k])=>sum(b.items,k)>0).map(([k,n])=>n+' '+sum(b.items,k).toLocaleString()).join(' · '):
        items.length?label+' · '+items.map(g=>agentLabel(g.key)+' '+unit(amounts.get(g.key))).join(' · '):details(b.items,label)
      const bar=button('',()=>showTip())
      bar.className='statBar'
      bar.setAttribute('aria-label',desc)
      function showTip(){
        tip.textContent=desc
        tip.hidden=false
        const rect=bar.getBoundingClientRect(),gRect=graph.getBoundingClientRect()
        const center=rect.left-gRect.left+rect.width/2
        tip.style.left=Math.max(0,Math.min(gRect.width-tip.offsetWidth,center-tip.offsetWidth/2))+'px'
      }
      bar.onmouseenter=bar.onfocus=showTip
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
      const stride=Math.ceil(buckets.length/7)
      if(i%stride===0)bar.append(node('small',(i/stride)%2?'minorTick':'',b.label))
      graph.append(bar)
    }
    if(!max)graph.append(node('span','statEmpty',metric==='cost'&&calls?t('暂无可估算费用','No pricing available'):metric==='tokens'&&missing?t('尚无 Token 读数，可查看调用次数','No token reports. See calls instead.'):t('暂无用量','No usage')))
    tip.hidden=true
    graph.append(tip)
    const detailsPanel=node('section','statPanel usageDetails')
    if(range.length){
      plot.append(graph)
      if(types)plot.append(legend)
      if(trend.childElementCount)plot.append(trend)
      const choices=tabs([['agent','Agent'],['project',t('项目','Project')],['account',t('账号','Account')],['model',t('模型','Model')]],detail,key=>{
        detail=key
        showDetail()
      })
      const [modelsTable,projectsTable]=breakdown(range,total,data.projects,{agents:accepted,model,start:+first,end:+shift(end,1)})
      const sections={agent:rank(groups),project:projectsTable,account:rank(distribution(range,metric,domains,true),true),model:modelsTable}
      const heading=node('div','statHeading')
      const unitLabel=node('span','detailUnit')
      heading.append(choices,unitLabel)
      detailsPanel.append(heading,...Object.values(sections))
      function showDetail(){
        for(const [i,[key,view]] of Object.entries(sections).entries()){
          view.hidden=key!==detail
          choices.children[i].setAttribute('aria-pressed',String(!view.hidden))
        }
        unitLabel.textContent=['agent','account'].includes(detail)?values.find(([key])=>key===metric)[1]:'Tokens'
      }
      showDetail()
    }else{
      const empty=node('div','statNoUsage')
      empty.append(icon('trend',23),node('span','',activeFilters?t('没有符合筛选条件的用量','No usage matches the filters'):t('这段时间暂无用量','No usage in this period')))
      plot.append(empty)
    }
    const previous=box.querySelector('.activityWindow')?.scrollLeft
    const calendar=activityMap({rows,year,today,metric,unit,t,english:en(),selectedDate,select:date=>{
      selectedDate=date
      draw()
      box.querySelector('.heatDay[tabindex="0"]')?.focus({preventScroll:true})
    }})
    box.replaceChildren(header,tools,plot,calendar,...(range.length?[detailsPanel]:[]))
    const strip=calendar.querySelector('.activityWindow')
    strip.scrollLeft=previous??0
  }
  return {load,resume,updateAccounts(){if(data&&identitySnapshot!==identities())return load()}}
}
