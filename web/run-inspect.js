import {copyButton,icon} from './ui.js'
import {filterLog,logRecords} from './task-data.js'
import {redactDiagnostic} from './diagnostics.js'

export function runInspector({api,modal,el,btn,report}) {
  function input(raw){
    const wrap=el('div','','drawerInspectWrap')
    const tools=el('div','','inspectTools')
    const copy=el('div','','inspectCopy')
    const safe=redactDiagnostic(raw)
    copy.append(copyButton(safe===raw?'复制模型输入':'复制脱敏输入',safe,report))
    tools.append(el('small','当前步骤 · 最近一次输入'),copy)
    const pane=el('pre',safe,'inspectPre')
    pane.tabIndex=0
    wrap.append(tools,pane)
    modal('模型输入',wrap)
  }
  function logs(root,id,run){
    const wrap=el('div','','drawerInspectWrap')
    const tools=el('div','','inspectTools logTools')
    const field=el('div','','logSearch')
    const search=el('input')
    search.type='search'
    search.placeholder='搜索日志'
    search.setAttribute('aria-label',search.placeholder)
    const pane=el('pre','正在读取日志…','inspectPre')
    pane.tabIndex=0
    pane.setAttribute('aria-label','运行日志')
    const copy=el('div','','inspectCopy')
    const limit=el('small','','inspectLimit')
    limit.hidden=true
    let raw='',records=[],follow=true,active=false,ready=false,timer
    const opts={errors:false,original:false}
    function render(reset=false){
      if(!ready)return
      const top=pane.scrollTop
      const text=filterLog(raw,records,{...opts,query:search.value})
      pane.textContent=text||(!raw?'暂无运行日志':search.value?'未找到匹配内容':opts.errors?'未找到错误记录':'暂无可读事件，可查看原始格式')
      pane.scrollTop=reset?0:follow&&!search.value?pane.scrollHeight:top
      copy.replaceChildren(...(text?[copyButton('复制当前日志',text,report)]:[]))
    }
    function toggle(label,action){
      const b=btn(label,()=>{
        const on=b.getAttribute('aria-pressed')!=='true'
        b.setAttribute('aria-pressed',String(on))
        action(on)
      },'logOption')
      b.setAttribute('aria-pressed','false')
      return b
    }
    const errors=toggle('仅错误',on=>{opts.errors=on;render(true)})
    const original=toggle('原始格式',on=>{opts.original=on;render(true)})
    const auto=toggle('自动滚动',on=>{follow=on;if(on)pane.scrollTop=pane.scrollHeight})
    auto.setAttribute('aria-pressed','true')
    auto.hidden=true
    search.oninput=()=>render(true)
    pane.onscroll=()=>{
      if(active&&!search.value&&follow&&pane.scrollTop+pane.clientHeight<pane.scrollHeight-16){
        follow=false
        auto.setAttribute('aria-pressed','false')
      }
    }
    field.append(icon('searchLog',15),search)
    field.onclick=()=>search.focus()
    tools.append(field,errors,original,auto,copy)
    wrap.append(tools,limit,pane)
    appendChecks(wrap,run)
    modal('运行日志',wrap)
    const dialog=wrap.closest('dialog')
    const live=()=>dialog?.open&&wrap.isConnected
    dialog.addEventListener('close',()=>clearTimeout(timer),{once:true})
    async function refresh(){
      if(!live())return
      try{
        const data=await api('detail',{root,id,log:true,logOnly:true})
        if(!live())return
        active=['starting','running','needs_approval'].includes(data.status)
        auto.hidden=!active
        limit.hidden=!data.logTruncated
        limit.textContent='仅显示最近 150 KB 日志'
        const safe=redactDiagnostic(data.terminal||'')
        if(!ready||raw!==safe){
          raw=safe
          const initial=!ready
          ready=true
          records=logRecords(raw,data.logTruncated)
          render(initial&&!active)
        }
        if(active)timer=setTimeout(refresh,1800)
      }catch(e){
        if(!live())return
        if(!ready)pane.textContent='读取日志失败 · '+e.message
        else report(e)
        tools.append(btn('重试',()=>{tools.lastChild.remove();refresh()},'logOption'))
      }
    }
    refresh()
  }
  function appendChecks(wrap,r){
    const {visual,process,checks=[],review}=r.verification||{}
    const report=r.report||{}
    const evidence=(report.localChecks||[]).map(c=>({label:c.label,ok:c.ok}))
    for(const item of report.unresolvedChecks||[]){
      evidence.push({label:'第 '+item.step+' 步 · '+item.label+' · '+item.id.slice(0,8),ok:false,
        note:[item.version,item.reason,item.next].join(' · ')})
    }
    for(const item of visual?.results||[]){
      evidence.push({label:item.width+' px 布局',ok:item.ok,note:item.failed?.join('、'),shot:r.layoutShots?.find(s=>s.width===item.width)})
    }
    for(const cmd of checks){
      const failed=['failed','error'].includes(cmd.status)||Number.isInteger(cmd.exitCode)&&cmd.exitCode!==0
      const ok=cmd.version==='旧版本'?undefined:failed?false:cmd.status==='done'&&cmd.exitCode===0?true:undefined
      evidence.push({label:cmd.label,ok,note:cmd.version||'未记录版本'})
    }
    const notes=[visual?.manual,process?.names?.length?'已核对 '+process.commands+' 条命令记录，以下操作需人工核实 · '+process.names.join('、'):'',
      report.localCoverage==='unsupported'?'本地规则未覆盖此格式，请核对内容':report.localCoverage==='existence'?'仅核对了交付文件是否存在':''].filter(Boolean)
    const show=['review_ready','blocked','failed','completed','merged','interrupted'].includes(r.status)
    const warning=review&&!['已确认交付','待人工核对'].includes(review)?review:''
    if(!show||!(evidence.length||notes.length||r.status==='blocked'&&warning))return
    const host=el('details','','deliveryChecks')
    wrap.append(host)
    const passed=evidence.filter(c=>c.ok===true).length
    const failed=evidence.filter(c=>c.ok===false).length
    const title=el('summary')
    const manual=notes.length>0||evidence.some(c=>c.ok==null)
    const state=failed?'有未通过的检查':passed?passed+' 项检查通过'+(manual?' · 需核实':''):'待核实'
    title.append(icon('down',14),el('strong','检查结果'),el('small',state))
    host.append(title)
    if(warning)host.append(el('p',warning))
    for(const c of evidence){
      const row=el('div','','evidenceRow')
      const badge=el('span',c.ok===true?'通过':c.ok===false?'未通过':'待核实')
      badge.dataset.result=c.ok===true?'pass':c.ok===false?'fail':'pending'
      const body=el('div',redactDiagnostic(c.label))
      if(c.note)body.append(el('small',c.note))
      row.append(badge,body)
      if(c.shot){
        const box=el('details'),img=el('img')
        img.alt='验收截图 '+c.shot.width+'px'
        img.loading='lazy'
        img.src=c.shot.url
        box.append(el('summary','查看截图'),img)
        body.append(box)
      }
      host.append(row)
    }
    for(const note of notes)host.append(el('p',note))
  }
  return {input,logs}
}
