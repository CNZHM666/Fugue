import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const css=fs.readFileSync('web/index.html','utf8').match(/<link rel="stylesheet"[^>]+>/g).join('\n')
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:960,height:660},deviceScaleFactor:1.5})
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)
    if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+css+'<body><div id="discussion" style="display:block;position:static;margin:16px"></div></body></html>'})
    if(!/^[\w.-]+\.(css|js)$/.test(file)||!fs.existsSync(path.join('web',file)))return route.abort()
    return route.fulfill({path:path.join('web',file)})
  })
  await page.goto('http://localhost/')
  for(const theme of ['dark','light']){
    await page.emulateMedia({colorScheme:theme})
    for(const width of [792,540,360,270]){
      for(const live of [false,true]){
        await page.evaluate(async({width,theme,live})=>{
          const {taskCard}=await import('/project-tasks.js')
          const {icon}=await import('/ui.js')
          const host=document.getElementById('discussion')
          document.documentElement.dataset.theme=theme
          host.style.width=width+'px'
          const run={id:'run',status:live?'running':'review_ready',canFollowUp:true,files:Array(22)}
          const title=live?'修复多 CLI 图片输入与模型能力调度缺陷及超长路径 abcdefghijklmnopqrstuvwxyz1234567890.ts':'修复多 CLI 图片输入与模型能力调度缺陷'
          const link={run:run.id,title,chat:{queue:[]},result:{checks:5,passed:5}}
          const el=(tag,text='',className='')=>Object.assign(document.createElement(tag),{textContent:text,className})
          const action=(label,onclick,cls)=>Object.assign(el('button',label,cls),{onclick})
          window.clicks=[]
          host.replaceChildren(taskCard(link,{current:()=>({runs:[run]}),el,icon,action,
            onTaskInput:()=>clicks.push('input'),openLink:()=>clicks.push('open'),onTaskAction:(_,op)=>clicks.push(op)}))
        },{width,theme,live})
        const card=page.locator('.linkedRun')
        const result=await card.evaluate(root=>{
          const rect=s=>root.querySelector(s).getBoundingClientRect()
          const title=rect('.runCardTitle'),badge=rect('.runCardState'),tools=rect('.runCardTools')
          for(const button of root.querySelectorAll('.runCardBtn'))button.click()
          return {clicks,stacked:tools.top>=badge.bottom-1,under:badge.top>=title.bottom-1,
            overflow:[root,...root.querySelectorAll('button,.runCardTitle,.runCardSub,.runCardTools')].some(n=>n.scrollWidth>n.clientWidth+1),
            gap:tools.left-title.right}
        })
        assert.deepEqual(result.clicks,live?['stop','input','open']:['input','open'])
        assert.ok(result.under&&!result.overflow,JSON.stringify({width,theme,live,result}))
        if(width<500)assert.ok(result.stacked)
        if(width>=790)assert.ok(!result.stacked&&result.gap>=18)
        if(!live&&[792,360].includes(width))await card.screenshot({path:path.join(os.tmpdir(),'fugue-card-'+theme+'-'+width+'.png')})
      }
    }
  }
  console.log('16 card layouts and actions passed')
}finally{await browser.close()}
