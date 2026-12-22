// Use the workspace composer for both initial edits and subsequent refinements.
// A refinement is generated from accumulated instructions; only the final diff is saved.
export function revisionEditor({api,el,btn,reversiblePlan,notebook,sync,updateSend,project,reset,attachments}) {
  const desk=document.querySelector('#revisionDesk'), input=document.querySelector('#quick')
  let seq=0, draft, applying=false
  function close(){
    seq++
    desk.hidden=true
    document.querySelector('#outline').inert=false
    document.querySelector('#scopeBar').inert=false
    desk.replaceChildren()
    draft=null
    updateSend()
  }
  function cancel(){
    if(applying)return
    close()
    reset()
    input.focus()
  }
  async function open(lines,instruction){
    if(applying || notebook.busy())return
    const root=project(), ticket=++seq
    const active=()=>ticket===seq && root===project()
    const before=notebook.snapshot()
    const note=el('span','正在整理修改建议…')
    note.setAttribute('role','status')
    const foot=el('div','','revisionFoot'),preview=el('div','','revisionDiff')
    const dismiss=btn('取消',cancel,'textButton')
    const apply=btn('应用修改',async()=>{
      if(!active() || applying || !draft)return
      applying=apply.disabled=dismiss.disabled=true
      try{
        await notebook.flush()
        if(!active())return
        if(input.value.trim())throw Error('请先发送或清空补充要求。')
        if(notebook.busy() || notebook.snapshot()!==draft.plan.text)throw Error('清单已变化，请取消后重新调整。')
        const {plan,text}=draft
        const result=await api('save',{root,revision:plan.revision,text})
        if(!active())return
        close()
        reset()
        await sync()
        if(project()===root)reversiblePlan(root,plan,result.revision,'清单已更新')
      }catch(e){note.textContent=e.message}
      finally{applying=apply.disabled=dismiss.disabled=false}
    },'primary')
    apply.hidden=true
    foot.append(note,dismiss,apply)
    desk.replaceChildren(preview,foot)
    desk.hidden=false
    document.querySelector('#outline').inert=true
    document.querySelector('#scopeBar').inert=true
    input.scrollIntoView({block:'nearest'})
    const paint=()=>{
      for(const change of draft.changes){
        if(change.where)preview.append(el('small',change.where))
        if(change.before)preview.append(el('div','− '+change.before,'removed'))
        if(change.after)preview.append(el('div','＋ '+change.after,'added'))
      }
      apply.hidden=false
    }
    try{
      const plan=draft?.plan || (await api('state',{root})).plan
      if(!active())return
      if(before!==plan.text)throw Error('清单已变化，请取消后重新调整。')
      const steps=[...(draft?.instructions||[]),instruction]
      const proposal=await api('workflow',{root,revision:plan.revision,op:'revise-list',files:(await attachments.upload()).id,
        lines:draft?.lines||lines,prior:draft?.changes?.slice(-20),instruction:steps.join('\n补充调整（以后者为准，保留其余修改）：')})
      if(!active())return
      if(notebook.snapshot()!==before)throw Error('清单已变化，请取消后重新调整。')
      draft={plan,lines:draft?.lines||lines,instructions:steps,...proposal}
      input.value=''
      paint()
      note.textContent=proposal.changes.length+' 处修改 · 可继续补充要求'
    }catch(e){
      if(draft)paint()
      note.textContent=e.message
    }
  }
  return {open,close,active:()=>!desk.hidden}
}
