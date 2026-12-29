import test from 'node:test'
import assert from 'node:assert/strict'
import {imageFailure,imageReason,reportedVision} from '../lib/vision.mjs'
import {openCodeModels,piModels} from '../lib/models.mjs'
import {catalog} from '../lib/planning.mjs'
import {localRoute} from '../lib/draft.mjs'
import {invocation} from '../lib/providers.mjs'
import {grokChannel} from '../lib/grok.mjs'
import {forImages} from '../lib/scheduler.mjs'

const neon='gemini-4-neon-medium'
const resources=[
  {agent:'agy1',protocol:'antigravity',available:true,models:[neon,'text'],textOnly:['text']},
  {agent:'legacy',protocol:'text',available:true,models:['other']},
]

test('模型未报告输入类型时保留未知状态，明确的文本模型与无传图接口分别提示',()=>{
  for(const types of [[],undefined,['unknown']])assert.deepEqual(reportedVision({inputModalities:types}),{})
  assert.equal(reportedVision({input_modalities:['text','image']}).vision,true)
  assert.equal(reportedVision({inputModalities:['text']}).vision,false)
  assert.equal(reportedVision({supportsImages:false}).vision,false)
  assert.ok(imageFailure('FUGUE_IMAGE_UNAVAILABLE'))
  assert.ok(imageFailure('I cannot read the attached images ("0.png" and "1.png") because this model does not support image input.'))
  assert.ok(!imageFailure('The old model does not support image input.'))
  assert.match(imageReason(resources[0],'text'),/模型不支持/)
  assert.match(imageReason(resources[1]),/传输接口/)
  assert.equal(imageReason(resources[0],neon),undefined)
  assert.deepEqual(catalog([{...resources[0],models:[],defaultModel:'text'}],true),[])
  assert.deepEqual(forImages(resources).map(r=>r.models),[[neon]])
  assert.deepEqual(openCodeModels('p/a\n{\n "capabilities":{"input":{"image":false}}\n}\np/b\np/c\n{"modalities":{"input":["image"]}}').map(m=>m.vision),[false,undefined,true])
  assert.equal(piModels('provider model context max-out thinking images\np a 32K 4K yes no')[0].vision,false)
})

test('自动和指定分工按各步依赖过滤，未指定时保留图片',()=>{
  const rows=catalog(resources,true),textRows=catalog(resources)
  assert.deepEqual(rows.map(r=>r.model),[neon])
  const route=steps=>localRoute(steps,rows,{},false,{vision:true,textRows,fixedRows:textRows})
  const steps=route([{title:'检查布局'},{title:'数据迁移',assignment:'@agy1:text',hint:{requiresImages:false}},
    {title:'写文档',assignment:'@legacy:other',hint:{requiresImages:false}},{title:'看图',assignment:'@agy1:'+neon}])
  assert.deepEqual(steps.map(h=>h.token),['@agy1:'+neon,'@agy1:text','@legacy:other','@agy1:'+neon])
  assert.throws(()=>route([{title:'看图',assignment:'@agy1:text'}]),/模型不支持/)
  assert.throws(()=>route([{title:'看图',assignment:'@legacy:other'}]),/传输接口/)
})

test('OpenCode 和 Pi 的附件逐个传递，保持空格、顺序与文本参数边界',()=>{
  const files=['a b.png','c.jpg']
  assert.deepEqual(invocation('opencode','p/m','-prompt',null,files).slice(-6),['--file',files[0],'--file',files[1],'--','-prompt'])
  assert.deepEqual(invocation('pi','','',null,files).slice(-3),['@a b.png','@c.jpg','-p'])
  assert.deepEqual(invocation('opencode','','hi'),['run','--format','json','--','hi'])
})

test('Antigravity ACP 恢复会话后先选模型和只读模式，按序发图，明确拒绝时不发纯文本',()=>{
  for(const image of [false,true]){
    const sent=[],events=[]
    const blocks=['a','b'].map(data=>({type:'image',mimeType:'image/png',data}))
    const rpc=grokChannel({agy:true,blocks,model:neon,session:'old',review:true,cwd:'project',prompt:'read',
      send:m=>sent.push(m),event:(...e)=>events.push(e),close:()=>{}})
    function respond(method,result){
      assert.equal(sent.at(-1).method,method)
      rpc.receive({id:sent.at(-1).id,result})
    }
    respond('initialize',{agentCapabilities:{promptCapabilities:{image}}})
    if(!image){
      assert.equal(sent.length,1)
      assert.match(events[0][1],/不支持图片/)
      continue
    }
    respond('session/load',{})
    assert.equal(sent.at(-1).params.modelId,neon)
    respond('session/set_model',{})
    assert.equal(sent.at(-1).params.modeId,'plan')
    respond('session/set_mode',{})
    assert.deepEqual(sent.at(-1).params,{sessionId:'old',prompt:[{type:'text',text:'read'},...blocks]})
    rpc.receive({method:'session/update',params:{sessionId:'old',update:{sessionUpdate:'agent_message_chunk',content:{text:'ok'}}}})
    respond('session/prompt',{stopReason:'end_turn'})
    assert.deepEqual(events.at(-1),['message','ok'])
  }
})
