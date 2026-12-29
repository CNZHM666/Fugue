// Standard USD per million tokens: input, cached input, output.
// https://developers.openai.com/api/docs/models/gpt-5.4
// https://platform.claude.com/docs/en/about-claude/pricing
const rates=new Map([
  ['gpt-6.3-astra',[8,.4,40]],['gpt-6.2-sol',[2,.1,10]],['gpt-6.1-sol',[2,.1,10]],
  ['gpt-6.1-terra',[1,.05,5]],['gpt-6-luna',[.1,.01,.5]],
  ['gpt-5.6-luna',[.2,.02,1.2]],['gpt-5.6-sol',[5,.5,30]],
  ['gpt-5.5',[5,.5,30]],['gpt-5.2',[1.75,.175,14]],['gpt-5.1',[1.25,.125,10]],
  ['gpt-5-mini',[.25,.025,2]],
  ['gpt-5.4-mini',[.75,.075,4.5]],['gpt-5.4-nano',[.2,.02,1.25]],
  ['gemini-4-carbon',[4,.2,20]],['gemini-4-neon',[3,.15,15]],
  ['gemini-3-flash-preview',[.5,.05,3]],['gemini-2.5-flash-lite',[.1,.01,.4]],
  ['gemini-2.5-flash',[.3,.03,2.5]],['gemini-2.5-pro',[1.25,.125,10]],
  ['deepseek-flash',[.3,.006,1.2]],['deepseek-v4-pro',[1.32,.044,3.96]],
  ['grok-4.7',[2,null,6]],['qwen4-max',[1.5,null,4.5]],
  ['kimi-k3',[3,.3,15,3]],['glm-5.3-flash',[.15,.03,.5,0]],
  ...['glm-5.1','glm-5.2','glm-5.3','glm-5.4'].map(id=>[id,[1.4,.26,4.4,0]]),
  ['gpt-5',[1.25,.125,10]],['gpt-5.4',[2.5,.25,15]],
  ['claude-sonnet-4',[3,.3,15]],['claude-opus-4',[15,1.5,75]],
  ['claude-sonnet-4-5',[3,.3,15]],['claude-sonnet-4-6',[3,.3,15]],
  ['claude-opus-4-5',[5,.5,25]],['claude-opus-4-6',[5,.5,25]],
  ['claude-haiku-4-5',[1,.1,5]]
])

export function tokenCost(model,base,read,output,write=0,time=Date.now()){
  if(![base,read,output,write].every(n=>Number.isSafeInteger(n)&&n>=0))return
  const id=String(model||'').toLowerCase().replace(/-(low|medium|high|xhigh|max)$/,'').replace(/^(openai|anthropic|google|deepseek|xai|moonshotai|zai|qwen)\//,'').replace(/-\d{4}-?\d\d-?\d\d$/,'')
  let rate=rates.get(id)
  if(!Array.isArray(rate)||write&&rate[3]==null||read&&rate[1]==null)return
  if(id==='gemini-2.5-pro'&&base+read>200000)rate=[2.5,.25,15]
  if(id.startsWith('gpt-')&&base+read>272000){
    if(!/^gpt-(6|5\.6)/.test(id))return
    rate=[2*rate[0],2*rate[1],1.5*rate[2]]
  }
  if(id.startsWith('claude')&&base+read>200000)return
  if(id.startsWith('deepseek-')){
    const date=new Date(time),hour=date.getUTCHours()
    const peak=date.getUTCDay()%6!==0&&(hour>=1&&hour<4||hour>=6&&hour<10)
    if(!peak)rate=rate.map(n=>n/2)
  }
  return (base*rate[0]+read*rate[1]+output*rate[2]+write*(rate[3]||0))/1e6
}
