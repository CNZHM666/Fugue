const form=document.querySelector('form'),mode=form.querySelector('select')
const field=form.querySelector('input'),message=document.querySelector('p')
document.querySelector('small').hidden=location.protocol==='https:'
if(location.search)message.textContent='配对码无效、已过期或尝试次数过多。'
mode.onchange=()=>{
  const pair=mode.value==='pair'
  field.value=''
  field.placeholder=pair?'6 位配对码':'远程访问口令'
  field.inputMode=pair?'numeric':'text'
  field.autocomplete=pair?'one-time-code':'current-password'
  field.focus()
}
form.onsubmit=async e=>{
  e.preventDefault()
  const button=form.querySelector('button')
  button.disabled=true
  try{
    const res=await fetch('/auth/'+mode.value,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({[mode.value==='pair'?'code':'password']:field.value})})
    if(res.ok)return location.replace('/'+location.hash)
    message.textContent=res.status===429?'尝试次数过多，请 15 分钟后重试。':'口令或配对码无效。'
  }catch{message.textContent='无法连接，请确认主机在线。'}
  finally{button.disabled=false}
}
