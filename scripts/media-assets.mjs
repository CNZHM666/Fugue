import fs from 'node:fs'
for(const [name,file] of Object.entries({
  'mermaid.min.js':'mermaid/dist/mermaid.min.js',

  'mermaid.LICENSE':'mermaid/LICENSE',
  'pdf.min.mjs':'pdfjs-dist/build/pdf.min.mjs',
  'pdf.worker.min.mjs':'pdfjs-dist/build/pdf.worker.min.mjs',
  'pdf.LICENSE':'pdfjs-dist/LICENSE'
})){
  fs.mkdirSync('web/vendor',{recursive:true})
  fs.copyFileSync('node_modules/'+file,'web/vendor/'+name)
}
