import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {contextLedger,recallKey} from '../lib/context-budget.mjs'
import {taskContextView} from '../lib/context.mjs'

const step={node:{title:'修复传图问题'},model:'Codex',originalRequest:'修复多 CLI 图片输入与模型能力调度缺陷，保留现有的检查和调度规则。'}
const recalls=[{kind:'decision',id:'decision:test',title:'模型视觉能力和 CLI 传输能力分别判断',version:'2',at:'2026-12-28'}]
const ledger=contextLedger('task')
const prompt=[ledger.mark(step.originalRequest,'goal',step.originalRequest),
  ledger.mark(recalls[0].title,'recalls',recallKey(recalls[0]))].join('\n')
const snapshots=[
  {index:0,time:Date.UTC(2026,11,28,5,21),model:'Pi',handoff:{decisions:['多张图片按用户选择的顺序传递。']}},
  {index:0,time:Date.UTC(2026,11,28,5,27),model:'Codex',handoff:{decisions:['Antigravity 通过原生 ACP 接口传递图片。']},
    injection:ledger.report(prompt),recalls}]
const view=taskContextView({},{steps:[step],snapshots},step,'codex')

const html=readFileSync('web/index.html','utf8')
const css=html.match(/<link rel="stylesheet"[^>]+>/g).join('\n')
const dialog=html.slice(html.indexOf('<dialog '),html.indexOf('</dialog>')+9)
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({deviceScaleFactor:1.5})
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)
    if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+css+'<body>'+dialog})
    if(!/^[\w.-]+\.(css|js)$/.test(file)||!existsSync(join('web',file)))return route.abort()
    return route.fulfill({path:join('web',file)})
  })
  await page.goto('http://localhost/')
  for(const theme of ['light','dark'])for(const width of [860,360,320]){
    await page.setViewportSize({width,height:780})
    await page.emulateMedia({colorScheme:theme})
    await page.evaluate(async({width,theme,view})=>{
      const {memoryDetails}=await import('/conversation.js')
      document.documentElement.dataset.theme=theme
      const el=(tag,text='',className='')=>Object.assign(document.createElement(tag),{textContent:text,className})
      if(width<500){
        view.memory.summary='超长文件名<em>原文</em>'+('long_filename_'.repeat(100))
        view.memory.details.summary=[{source:'任务交接',state:'partial'}]
      }
      const actions=el('div','','modalActions')
      const close=el('button','关闭','primary')
      close.onclick=()=>document.querySelector('dialog').close()
      actions.append(el('span'),close)
      document.querySelector('#dialogTitle').textContent='对话记忆详情'
      document.querySelector('#modalBody').replaceChildren(memoryDetails(view,el),actions)
      document.querySelector('dialog').showModal()
    },{theme,width,view})
    const modal=page.locator('dialog')
    const states=await modal.locator('.ctxMemStatus').allTextContents()
    assert.deepEqual(states.slice(0,4),['本轮已注入','仅保留','仅保留','本轮已注入'])
    assert.deepEqual(await modal.locator('.ctxMemModalHead strong').allTextContents().then(x=>x.slice(0,3)),['当前目标','执行者报告','本轮召回'])
    if(width<500){
      await modal.locator('summary').click()
      assert.equal(await modal.locator('details[open]').count(),1)
      assert.equal(await modal.locator('em').count(),0)
    }
    const overflow=await modal.evaluate(root=>[root,...root.querySelectorAll('.ctxMemModal,.ctxMemEntry,.ctxMemMeta,.modalActions')]
      .some(node=>node.scrollWidth>node.clientWidth+1))
    assert.equal(overflow,false,theme+' '+width)
    if(width===860)await modal.screenshot({path:join(tmpdir(),'fugue-memory-'+theme+'.png')})
    await modal.locator('button.primary').click()
    assert.equal(await modal.isVisible(),false)
  }
  console.log('6 memory detail layouts and interactions passed')
}finally{await browser.close()}
