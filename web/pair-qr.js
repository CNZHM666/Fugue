// QR version 5-L, byte mode, one Reed-Solomon block, mask 0.
// Pairing URLs are encoded entirely on-device.
export function pairMatrix(url){
  const bytes=new TextEncoder().encode(url)
  if(bytes.length>106)throw Error('配对链接过长，请输入六位码')
  const data=[0x40|(bytes.length>>4)]
  let last=bytes.length
  for(const b of bytes){
    data.push(((last&15)<<4)|(b>>4))
    last=b
  }
  data.push((last&15)<<4)
  for(let i=0;data.length<108;i++)data.push(i%2?17:236)
  function multiply(a,b){
    let result=0
    while(b){
      if(b&1)result^=a
      b>>=1
      a=(a<<1)^(a&128?0x11d:0)
    }
    return result
  }
  let generator=[1],power=1
  for(let i=0;i<26;i++){
    generator=[...generator,0].map((v,j)=>v^multiply(generator[j-1]||0,power))
    power=multiply(power,2)
  }
  const block=data.concat(Array(26).fill(0))
  for(let i=0;i<108;i++){
    const factor=block[i]
    generator.forEach((v,j)=>block[i+j]^=multiply(v,factor))
  }
  const words=data.concat(block.slice(108))
  const grid=Array.from({length:37},()=>Array(37).fill(null))
  function square(x,y,r){
    for(let i=-r;i<=r;i++)for(let j=-r;j<=r;j++){
      const d=Math.max(Math.abs(i),Math.abs(j))
      if(grid[y+i]&&x+j>=0&&x+j<37)grid[y+i][x+j]=r===2?d!==1:d!==2&&d!==4
    }
  }
  for(let i=0;i<37;i++)grid[i][6]=grid[6][i]=i%2===0
  square(3,3,4);square(33,3,4);square(3,33,4);square(30,30,2)
  for(let i=0;i<15;i++){
    const bit=!!(0x77c4&(1<<i))
    if(i<8)grid[i<6?i:i+1][8]=bit
    else grid[8][i===8?7:14-i]=bit
    if(i<8)grid[8][36-i]=bit
    else grid[22+i][8]=bit
  }
  grid[29][8]=true
  let index=0,up=true
  for(let col=36;col>0;col-=2){
    if(col===6)col--
    for(let row=0;row<37;row++){
      const y=up?36-row:row
      for(const x of [col,col-1])if(grid[y][x]===null){
        const bit=(words[index>>3]>>(7-index%8))&1
        grid[y][x]=!!(bit^((x+y+1)&1))
        index++
      }
    }
    up=!up
  }
  return grid
}
export function drawPair(canvas,url){
  const grid=pairMatrix(url)
  canvas.width=canvas.height=225
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='white'
  ctx.fillRect(0,0,225,225)
  ctx.fillStyle='black'
  grid.forEach((row,y)=>row.forEach((dark,x)=>{if(dark)ctx.fillRect(20+x*5,20+y*5,5,5)}))
}
