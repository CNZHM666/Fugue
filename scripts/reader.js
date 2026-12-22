import {basicSetup} from 'codemirror'
import {EditorView,keymap} from '@codemirror/view'
import {EditorState,Compartment} from '@codemirror/state'
import {openSearchPanel,closeSearchPanel,gotoLine} from '@codemirror/search'
import {tags} from '@lezer/highlight'
import {HighlightStyle,syntaxHighlighting,StreamLanguage,foldService} from '@codemirror/language'
import {python} from '@codemirror/lang-python'
import {javascript} from '@codemirror/lang-javascript'
import {json} from '@codemirror/lang-json'
import {yaml} from '@codemirror/lang-yaml'
import {html} from '@codemirror/lang-html'
import {css} from '@codemirror/lang-css'
import {java} from '@codemirror/lang-java'
import {cpp} from '@codemirror/lang-cpp'
import {toml} from '@codemirror/legacy-modes/mode/toml'
import {shell} from '@codemirror/legacy-modes/mode/shell'
import {oneDark} from '@codemirror/theme-one-dark'
import {indentationMarkers} from '@replit/codemirror-indentation-markers'
const light=syntaxHighlighting(HighlightStyle.define([
 {tag:tags.comment,color:'#717c75'},
 {tag:tags.keyword,color:'#885290'},
 {tag:[tags.number,tags.bool,tags.null],color:'#a9542c'},
 {tag:[tags.string,tags.regexp],color:'#237154'},
 {tag:[tags.propertyName,tags.function(tags.variableName),tags.className],color:'#285e96'},
 {tag:[tags.tagName,tags.typeName],color:'#966124'},
 {tag:tags.operator,color:'#665666'}
]))
const deps={token(s){
  if(s.match(/#.*/))return 'comment'
  if(s.match(/(===?|!=|~=|[<>]=?)/))return 'operator'
  if(s.match(/\d[\w.*+-]*/))return 'number'
  if(s.match(/[\w.-]+/))return 'variableName'
  s.next();return null
}}
function language(path){
 const ext=path.toLowerCase().split('.').pop()
 if(/(^|\/)requirements[^/]*\.txt$/i.test(path))return StreamLanguage.define(deps)
 if(/^(mjs|cjs|js|jsx|ts|tsx|mts|cts)$/.test(ext))return javascript({typescript:ext.includes('ts'),jsx:ext.endsWith('x')})
 return ({py:python,pyw:python,spec:python,json,jsonc:json,html,htm:html,css,java,c:cpp,h:cpp,cpp,yaml,yml:yaml,toml:()=>StreamLanguage.define(toml),sh:()=>StreamLanguage.define(shell)})[ext]?.()||[]
}
export function readCode(parent,path,doc){
 const theme=new Compartment()
 const colors=()=>document.documentElement.dataset.theme==='dark'||(document.documentElement.dataset.theme==='system'&&matchMedia('(prefers-color-scheme:dark)').matches)?oneDark:light
 const sections=foldService.of((state,from,to)=>{
   const line=state.doc.lineAt(from)
   if(!/^\s*\[/.test(line.text))return null
   let end=to
   for(let i=line.number+1;i<=state.doc.lines;i++){
     const next=state.doc.line(i)
     if(/^\s*\[/.test(next.text))break
     if(next.text.trim())end=next.to
   }
   return end>to?{from:to,to:end}:null
 })
 const view=new EditorView({parent,doc,extensions:[
  EditorState.readOnly.of(true),EditorView.editable.of(false),EditorView.contentAttributes.of({tabindex:'0','aria-label':path}),
  keymap.of([{key:'Mod-g',run:gotoLine}]),basicSetup,path.endsWith('.toml')?sections:[],indentationMarkers(),doc.length<800000?language(path):[],theme.of(colors())
 ]})
 return {view,goto:()=>gotoLine(view),closeSearch:()=>closeSearchPanel(view),find:()=>openSearchPanel(view),
 theme:()=>view.dispatch({effects:theme.reconfigure(colors())}),
 jump:n=>{const pos=view.state.doc.line(Math.min(n,view.state.doc.lines)).from;view.dispatch({selection:{anchor:pos},effects:EditorView.scrollIntoView(pos,{y:'center'})})}}
}
