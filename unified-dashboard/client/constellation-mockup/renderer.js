import * as shader from './shaders'
export function renderer(canvas,C){
const gl=canvas.getContext('webgl2',{alpha:false,antialias:false})
if(!gl)return
const P=C.length,ids=C.map((_,i)=>i),tau=Math.PI*2,span=1.4,systems=[],owner=-2,clamp=(n,a,b)=>Math.max(a,Math.min(n,b)),reduced=matchMedia('(prefers-reduced-motion: reduce)')
let w,h,dpr,selected=-1,planet=-1,t=0,points=[],moons=[],hover=-1,hotMoon=-1,hudPulse=0
const {cos,sin,hypot,PI}=Math,add=(a,b)=>a.map((v,i)=>v+b[i]),mul=(a,k)=>a.map(v=>v*k),dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0)
const unit=a=>mul(a,1/hypot(...a)),mix=(a,b,k)=>add(mul(a,1-k),mul(b,k))
const axis=(i,a)=>[0,1,2,3].map(j=>j===3?cos(a/2):j===i?sin(a/2):0)
function product([x,y,z,s],[a,b,c,d]){
 return [s*a+x*d+y*c-z*b,s*b+y*d+z*a-x*c,s*c+z*d+x*b-y*a,s*d-x*a-y*b-z*c]
}
function rotate(q,v){return product(product(q,[...v,0]),[-q[0],-q[1],-q[2],q[3]]).slice(0,3)}
const orientation=(yaw,pitch,roll)=>product(product(axis(1,yaw),axis(0,pitch)),axis(2,roll))
const initial=orientation(0,-.72,-.20),zero=[0,0,0]
let centerOffsetX,warpSpeed=0,warpCount=0,travel=zero
let q=initial,center=zero,distance=0,focal,eye,basis,world=[]
const bands={draft:.318,queue:.318,run:.568,block:.714,ask:.828,review:1.034}

const speeds={run:.038,queue:.015,draft:.015,block:.011,ask:.011,review:.0045}
const cardOmega=(state,r)=>speeds[state]
const massive=c=>c.sessions.length>=12
const layout=C.map(({state},i)=>{
 if(massive(C[i]))return [3.58,1.29*span,.072]
 const base=bands[state],group=ids.filter(j=>!massive(C[j])&&bands[C[j].state]===base)
 const phase=base<.4?.11:base<.7?.81:state==='block'?5.53:state==='ask'?3.88:.26
 return [group.indexOf(i)*tau/group.length+phase+.08*sin(i*8),span*(base+.034*sin(i*4.8+.6)),span*.024*sin(i*3.7)]
})

function locations(){
 world=layout.map(([a,r,y],i)=>{
  const angle=a+t*cardOmega(C[i].state,r)
  return [r*cos(angle),y,r*sin(angle)]
 })
 world.push(zero)
}
function project(v){
 const delta=add(v,mul(center,-1)),depth=distance-dot(delta,basis[2])
 return [centerOffsetX+focal*dot(delta,basis[0])/depth,originY-focal*dot(delta,basis[1])/depth,depth]
}
const horizon=.0145*span,e2=32
let flight,originY,lens
function lensProject(p,i){
 const [x,y,z]=p
 if(i===P||i===selected||!(z>lens.z&&lens.z>0))return p
 const dx=x-lens.x,dy=y-lens.y,d=hypot(dx,dy),beta=d/lens.unit
 if(beta>=34)return p
 let lo=beta,hi=(beta+Math.sqrt(beta*beta+4*e2))/2
 for(let k=0;k<16;k++){
  const m=(lo+hi)/2,u=clamp((m-20)/14,0,1)
  if(m-e2*(1-u*u*(3-2*u))/m<beta)lo=m
  else hi=m
 }
 const theta=Math.atan2(dy,dx),r=hi*lens.unit
 const image=[lens.x+r*cos(theta),lens.y+r*sin(theta),z]
 image.bend={theta,amount:clamp((r-d)/r,0,.7),delta:r-d}
 return image
}
function makeSystem(c,i){
 const flat=[],entries=c.star?[{s:c.star,j:owner}]:[]
 function branch(parent){
  const children=c.sessions.map((s,j)=>({s,j})).filter(({s})=>s.parent===(parent?.s.id??null))
  const dense=massive(c),tracks=Math.min(children.length,dense?5:3)
  return children.map(({s,j},n)=>{
   const k=n%tracks,depth=s.depth
   const radius=parent?parent.gap*(.26+.03*k):.012+.072*(k+1)/tracks
   const gap=parent?radius:.072/tracks
   const plane=dense?orientation(.47*(j+k),-.45+.19*k,.33*sin(j)):parent?orientation(.22*j,-.46+.05*k,.24):orientation(i*2.39+.26,.33+.17*sin(i*1.7),.19*cos(i)+.08*k)
   const u=rotate(plane,[1,0,0]),v=rotate(plane,[0,0,1])
   const path=a=>add(mul(u,radius*cos(a)),mul(v,radius*sin(a)))
   const node={s,j,parent,path,gap,ring:Array.from({length:97},(_,l)=>path(tau*l/96)),
    speed:parent?parent.speed*1.68:.15+.18/(1+k),phase:parent?n*tau/children.length+PI/2:i*.713+k*2.4+Math.floor(n/tracks)*tau/Math.ceil((children.length-k)/tracks),
    size:parent?parent.size*.61:dense?.006:.009,drawRing:n<tracks}
   flat.push(node);entries.push(node)
   node.children=branch(node)
   return node
  })
 }
 return {roots:branch(null),flat,entries}
}
systems.push(...C.map(makeSystem))
function positions(i,time){
 const result=[]
 function orbit(node,base){
  const pos=result[node.j]=add(base,node.path(time*node.speed+node.phase))
  for(const child of node.children)orbit(child,pos)
 }
 for(const root of systems[i].roots)orbit(root,world[i])
 return result
}
let seed=82117
const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296),noise=()=>random()+random()+random()-1.5
const header=shader.shader0
const quad=`out vec2 uv;
void main(){
 uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(uv*2.-1.,0.,1.);
}`
function program(fragment,vertex=quad){
 const p=gl.createProgram()
 for(const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,'out vec4 outColor;\n'+fragment]]){
  const s=gl.createShader(type);gl.shaderSource(s,header+src);gl.compileShader(s)
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s))
  gl.attachShader(p,s);gl.deleteShader(s)
 }
 gl.linkProgram(p)
 if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p))
 const loc=Object.fromEntries(Array.from({length:gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS)},(_,i)=>{
  let n=gl.getActiveUniform(p,i).name;return [n,gl.getUniformLocation(p,n)]
 }))
 return ()=>{
  gl.useProgram(p)
  if(loc.haze)gl.uniform1f(loc.haze,haze)
  if(loc.basis)gl.uniformMatrix3fv(loc.basis,false,basis.flat())
  if(loc.shiftY)gl.uniform1f(loc.shiftY,1-2*originY/h)
  if(loc.shift)gl.uniform1f(loc.shift,2*centerOffsetX/w-1)
  if(loc.grainMap)gl.uniform1i(loc.grainMap,3)
  if(loc.eye)gl.uniform3fv(loc.eye,eye)
  if(loc.res)gl.uniform2f(loc.res,canvas.width,canvas.height)
  if(loc.time)gl.uniform1f(loc.time,t)
  if(loc.F)gl.uniform1f(loc.F,focal*dpr)
  if(loc.density)gl.uniform1f(loc.density,dpr)
  if(loc.field)gl.uniform1i(loc.field,1)
  return loc
 }
}
function noiseVolume(){
 const data=Uint8Array.from({length:64**3},()=>random()*256)
 gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_3D,gl.createTexture())
 gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,64,64,64,0,gl.RED,gl.UNSIGNED_BYTE,data)
 gl.generateMipmap(gl.TEXTURE_3D)
 gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
 gl.activeTexture(gl.TEXTURE0)
}
const grainSize=1024
function buildGrain(){
 const generate=program(shader.shader1)
 const fbo=gl.createFramebuffer()
 gl.activeTexture(gl.TEXTURE3)
 gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
 gl.texStorage2D(gl.TEXTURE_2D,11,gl.RGBA8,grainSize,grainSize)
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
 for(const edge of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,edge,gl.REPEAT)
 const ext=gl.getExtension('EXT_texture_filter_anisotropic')
 if(ext)gl.texParameterf(gl.TEXTURE_2D,ext.TEXTURE_MAX_ANISOTROPY_EXT,Math.min(4,gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
 gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
 gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,gl.getParameter(gl.TEXTURE_BINDING_2D),0)
 gl.viewport(0,0,grainSize,grainSize)
 generate();screen()
 gl.deleteFramebuffer(fbo)
 gl.generateMipmap(gl.TEXTURE_2D)
 gl.activeTexture(gl.TEXTURE0)
}
let hdr,scene,lensed,glow=[]
function resize(){
 for(const target of [scene,lensed,...glow])if(target){gl.deleteTexture(target.tex);gl.deleteFramebuffer(target.fbo)}
 w=canvas.clientWidth;h=canvas.clientHeight;dpr=Math.min(devicePixelRatio,2,Math.sqrt(2200000/(w*h)))
 canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)
 function buffer(k){
  const width=Math.ceil(canvas.width/k),height=Math.ceil(canvas.height/k),tex=gl.createTexture(),fbo=gl.createFramebuffer()
  gl.bindTexture(gl.TEXTURE_2D,tex)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  for(const wrap of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,wrap,gl.CLAMP_TO_EDGE)
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
  do{
   gl.texImage2D(gl.TEXTURE_2D,0,hdr?gl.RGBA16F:gl.RGBA8,width,height,0,gl.RGBA,hdr?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null)
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0)
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE)break
   if(!hdr)throw Error('Framebuffer incomplete')
   hdr=false
  }while(true)
  return {width,height,tex,fbo}
 }
 scene=buffer(1);lensed=buffer(1);glow=[2,4,8].map(buffer)
}
function target(dest,source){
 gl.bindFramebuffer(gl.FRAMEBUFFER,dest?dest.fbo:null)
 gl.viewport(0,0,dest?dest.width:canvas.width,dest?dest.height:canvas.height)
 gl.bindTexture(gl.TEXTURE_2D,source?source.tex:null)
}
const screen=()=>gl.drawArrays(gl.TRIANGLES,0,3)
function postprocess(){
 const blur=program(`in vec2 uv;
 uniform float threshold,gain;
 void main(){
  vec2 s=vec2(.88,.88)/vec2(textureSize(image,0));
  vec3 c=(texture(image,uv+s).rgb+texture(image,uv-s).rgb+texture(image,uv+vec2(s.x,-s.y)).rgb+texture(image,uv+vec2(-s.x,s.y)).rgb)*.25;
  float m=max(c.r,max(c.g,c.b));
  outColor=vec4(c*gain*smoothstep(threshold,threshold+.14,m),1.);
 }`)
 const finish=program(shader.shader2)
 return ()=>{
  gl.disable(gl.BLEND)
  const l=blur()
  for(let i=0;i<5;i++){
   if(i===3){gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE)}
   target(glow[i<3?i:4-i],i===0?lensed:glow[i<3?i-1:5-i])
   gl.uniform1f(l.threshold,i===0?.22:-1);gl.uniform1f(l.gain,i>=3?.88:1);screen()
  }
  gl.disable(gl.BLEND);target(null,lensed)
  gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,glow[0].tex);gl.activeTexture(gl.TEXTURE0)
  const pass=finish()
  gl.uniform1i(pass.bloom,2);gl.uniform1f(pass.pulse,hudPulse);screen()
 }
}
function mesh(stride){
 const vao=gl.createVertexArray(),buf=gl.createBuffer()
 gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buf)
 for(let i=0;i<stride/4;i++){
  gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,stride*4,i*16)
 }
 return data=>{
  gl.bindVertexArray(vao)
  if(data){gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(data),gl.DYNAMIC_DRAW)}
 }
}
const remoteCount=24,rayCount=7
let dustCount
const shafts=shader.shader3
function stardust(){
 const use=program(`in vec3 tint;in float blur;
 void main(){
  vec2 p=gl_PointCoord*2.-1.;
  float d=dot(p,p);
  float disc=(1.-smoothstep(.67,1.,d))*(.48+.52*smoothstep(.38,.82,d));
  outColor=vec4(tint*mix(exp(-4.2*d),disc,blur),0.);
 }`,shafts+shader.shader4)
 const particles=mesh(4)
 particles(Array.from({length:850*4},random))
 return side=>{
  dustCount=canvas.clientWidth<600?550:850
  const u=use();gl.uniform1f(u.focus,distance);gl.uniform1f(u.bhZ,lens.z>0?lens.z:1e6);gl.uniform1f(u.side,side)
  particles();gl.drawArrays(gl.POINTS,0,dustCount)
  gl.bindVertexArray(null)
 }
}
function distantGalaxies(){
 const use=program(shader.shader5,`layout(location=0) in vec4 seed;
 out vec3 hue;flat out float tilt;
 void main(){
  vec3 v=seed.xyz*basis;
  gl_Position=clipPoint(v);
  gl_PointSize=clamp(F*.081,24.*density,106.*density)*(.44+.56*seed.w);
  tilt=seed.w*43.;
  hue=mix(vec3(.56,.68,.84),vec3(.92,.75,.52),seed.w);
 }`)
 const data=[],bind=mesh(4)
 const fieldStars=[]
 for(let i=0;i<remoteCount;i++){
  const y=1.-(i+.5)*2/remoteCount,r=Math.sqrt(1-y*y),a=i*2.39996
  const p=i<3?rotate(initial,unit([[.53,.29,-1],[-.32,.37,-1],[.48,-.26,-1]][i])):[r*cos(a),y,r*sin(a)]
  data.push(...p,random())
  for(let j=0;j<175;j++)fieldStars.push(p.map(x=>x+noise()*.129))
 }
 bind(data)
 return {fieldStars,draw(){
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE)
  use();bind();gl.drawArrays(gl.POINTS,0,remoteCount);gl.bindVertexArray(null)
 }}
}
const aetherGLSL=shader.shader6
let haze=1

function galaxy(){
 const remote=distantGalaxies(),deepField=remote.draw
 const sky=program(shafts+aetherGLSL+shader.shader7)
 const cloud=program(shader.shader8,shader.shader9)
 const particles=mesh(8),data=[]
 const emit=(a,r,y,size,color,k,mode)=>{
  data.push(a,mode?r*span:r,mode?y*span:y,mode>1?size*span:size,...mul(color,k),mode)
 }
 const gold=[1,.76,.48],blue=[.42,.58,.80],rose=[.72,.28,.18]
 const spectrum=[[.70,.82,.98],[.95,.96,1],[1,.93,.82],[.95,.76,.54],[.84,.52,.34]]
 const arm=(r,i)=>i%4*PI/2+2.35*Math.log(r+.065)+.1*sin(16*r+i%4)+.24
 for(let i=0;i<44000;i++){
  const y=random()*2-1,a=random()*tau,r=Math.sqrt(1-y*y)
  emit(cos(a)*r,y,sin(a)*r,1.35+random()**6*3.2,spectrum[i%4],.09+.73*random()**4,0)
 }

 for(const p of remote.fieldStars)emit(...p,1.1+random()**5*2.7,spectrum[Math.floor(random()*4)],.036+.58*random()**4,0)
 function smoothRamp(r){return clamp((r-.07)*2.1,.19,1)}
 function gas(dust){
  for(let i=0;i<(dust?4400:7800);i++){
   const r=.095+random()*1.23,a=arm(r,i)+noise()*(.13+random()*.42)+(dust?-.225:i%5===0?.37:0)
   const f=Math.max(.02,1-r*.73),h=sin(a*3+9*r)*.016
   const c=mix(gold,blue,clamp((r-.17)*3.9,0,1))
   if(dust)emit(a,r,h+noise()*.023,.029+random()*.091,[1,0,0],.53*f,3)
   else{
    emit(a,r,h+noise()*.059,.042+random()*.138,c,f*(.005+random()*.016)*smoothRamp(r),2)
    if(i%11===0&&r>.35)emit(a+.131,r,h+noise()*.03,.023+random()*.074,rose,.055*f,2)
   }
  }
 }
 gas(false)
 for(let i=0;i<860;i++){
  let r=.06+random()*.29
  emit(random()*tau,r,noise()*.24,.08+random()*.21,gold,.009*(1-r*2),2)
 }
 for(let i=0;i<68;i++){
  const shift=noise()*.42,phase=random()*tau
  for(let j=0;j<128;j++){
   const r=.16+j*.008
   emit(arm(r,i)+shift+.045*sin(33*r+phase),r,.022*sin(19*r+phase),.016+random()*.024,i%7?blue:rose,(i%7?.021:.011)*(1-r*.7),2)
  }
 }

 const clusters=Array.from({length:39},()=>[random()*tau,.68+random()*.82,noise()*.56])
 for(let i=0;i<84000;i++){
  let r=.105+random()**.88*1.24,a=arm(r,i)+noise()*(.16+random()**2*1.3),y=noise()*.078+.016*sin(a*3+9*r)
  if(i<11000){r=.045+random()**1.4*.31;a=random()*tau;y=noise()*.245}
  if(i>=80000){let [angle,radius,alt]=clusters[i%clusters.length];r=radius+noise()*.038;a=angle+noise()*.034;y=alt+noise()*.035}
  let col=r<.34?spectrum[2+i%3]:spectrum[i%9<6?i%2:i%5]
  let brightness=(.029+random()**6*.84)*Math.max(.13,1.04-r*.57)
  emit(a,r,y,1.23+random()**5*2.35,col,brightness,1)
 }
 const starEnd=data.length/8
 gas(true)
 for(let i=0;i<1500;i++)emit(random()*tau,.09+random()*.89,noise()*.02,.032+random()*.081,[1,0,0],.39,3)
 const warp=program(`in float tail;
 void main(){
  vec3 c=mix(vec3(.29,.49,.73),vec3(1.,.96,.89),tail);
  outColor=vec4(c*tail*tail*.72,0.);
 }`,shader.shader10)
 const trails=mesh(8),streaks=[]
 for(let i=0;i<starEnd;i+=5)if(data[8*i+7]<1.5&&data[8*i+5]>.087)streaks.push(...data.slice(8*i,8*i+8))
 trails(streaks);gl.vertexAttribDivisor(0,1);gl.vertexAttribDivisor(1,1)
 particles(data)
 return ()=>{
  target(scene);gl.disable(gl.BLEND);sky();screen()
  deepField()
  particles();cloud();gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  gl.drawArrays(gl.POINTS,0,starEnd)
  warpCount=0
  if(warpSpeed>0){
   const loc=warp()
   gl.uniform1f(loc.speed,warpSpeed);gl.uniform3fv(loc.velocity,travel)
   warpCount=streaks.length/8
   trails();gl.drawArraysInstanced(gl.LINES,0,2,warpCount)
   particles();cloud()
  }
  gl.drawArrays(gl.POINTS,starEnd,data.length/8-starEnd)
  gl.bindVertexArray(null);gl.disable(gl.BLEND)
 }
}
function blackHole(){
 const useLens=program(aetherGLSL+shader.shader11)
 return ()=>{target(lensed,scene);gl.disable(gl.BLEND);gl.uniform4f(useLens().gravity,lens.x*dpr,(h-lens.y)*dpr,lens.unit*dpr,e2);screen()}
}
const palette={draft:[.096,.284,1.21],queue:[.56,.59,.56],run:[1,.99,.97],block:[.90,.34,.26],ask:[1,.62,.19],review:[.40,.78,.66]}
let rendered=0
const spinAngle=i=>C[i].state==='run'&&!reduced.matches?i*1.37+t*(.26+.021*(i%5)):0
function solar(){
 const use=program(shader.shader12,shader.shader13)
 const meshData=mesh(12)
 let segments,first,count
 function prepare(){
  const lines=[],sprites=[]
  segments=[]
  rendered=0
  function loop(vertices,col,front){
   segments.push([lines.length/12,vertices.length])
   for(const v of vertices)lines.push(...v,front?-1:1,...col,0,0,0,0,0)
  }
  for(const i of ids){
   const c=C[i],base=world[i],active=i===selected,col=palette[c.state],z=points[i][2]
   const visibility=1
   const strength=(active||selected<0?1:.072)*visibility
   const color=mul(col,strength)
   if(z<=0)continue
   const large=active||z<.7
   sprites.push([...base,active?-.237:.237,...mul(color,(hover===i||active&&planet===owner?2.1:1.14)),1,spinAngle(i),0,0,.065])
   const bodies=positions(i,t)
   for(const node of systems[i].flat){
    const {s,j,path,parent,ring,size}=node
    const basePos=parent?bodies[parent.j]:base,pos=bodies[j]
    const lit=active&&(planet===j||hotMoon===j)
    rendered++
    if(node.drawRing&&(!parent||large&&(!massive(c)||lit||planet===parent.j||hotMoon===parent.j)))loop(ring.map(v=>add(basePos,v)),mul(parent?[.76,.86,.95]:color,(large?.163:.084)/Math.max(1,systems[i].roots.length*.16)),active)
    const running=s.status==='running',tint=running?[1,.72,.40]:s.status==='error'?[.93,.31,.16]:[.66,.78,.93]
    if(running){
     segments.push([lines.length/12,31])
     for(let m=0;m<=30;m++)lines.push(...add(basePos,path(t*node.speed+node.phase-.022*m)),active?-1:1,...mul(tint,visibility*1.3*(1-m/30)**2),0,0,0,0,0)
    }
    sprites.push([...pos,active?-size:size,...mul(tint,strength*(large?1:1.75)),running?3:2,...unit(add(base,mul(pos,-1))),+lit])
   }
  }
  sprites.sort((a,b)=>dot(b.slice(0,3),mul(basis[2],-1))-dot(a.slice(0,3),mul(basis[2],-1)))
  first=lines.length/12;count=sprites.length
  meshData(lines.concat(sprites.flat()))
 }
 return side=>{
  if(side>0)prepare()
  const u=use()
  gl.uniform1f(u.bhZ,lens.z>0?lens.z:1e6);gl.uniform1f(u.side,side)
  meshData();gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  for(const [start,count] of segments)gl.drawArrays(gl.LINE_STRIP,start,count)
  gl.drawArrays(gl.POINTS,first,count);gl.bindVertexArray(null)
 }
}

hdr=!!gl.getExtension('EXT_color_buffer_float')
noiseVolume();buildGrain()
const disk=galaxy(),hole=blackHole(),stars=solar(),dust=stardust(),finish=postprocess()
return (time,index,moon,zoom,az,el,u,left,right)=>{
 if(w!==canvas.clientWidth||h!==canvas.clientHeight)resize()
 t=time;selected=index;planet=moon;locations()
 const goalX=(left+right)/2
 const angle=orientation(az,el,index===P?-.092:-.20)
 const room=Math.min(h,right-left)
 const scale=index===P?room*2.09:index>=0?room*2.18:Math.min(w*.396,(right-left)*.408,(h-112)*.43)
 focal=Math.max(Math.min(w,h)*.99,Math.max(w,h)*.63)
 const goal=focal*(index<0?span:1)/(scale*zoom)
 const target=world[index]||zero
 warpSpeed=0
 if(u<1&&distance){
  if(!flight||u<=flight.u)flight={cx:centerOffsetX,from:center,dist:distance,q}
  flight.u=u
  const k=u**3*(10+u*(6*u-15))
  warpSpeed=16*u*u*(1-u)**2
  focal/=1+.04*warpSpeed
  centerOffsetX=flight.cx*(1-k)+goalX*k
  travel=add(add(target,mul(flight.from,-1)),mul(rotate(q,[0,0,1]),goal-flight.dist))
  center=mix(flight.from,target,k);distance=flight.dist*(1-k)+goal*k
  q=unit(mix(flight.q,angle,k))
 }else{
  flight=null;center=target;distance=goal;centerOffsetX=goalX;q=angle
 }
 originY=h/2
 basis=[[1,0,0],[0,1,0],[0,0,1]].map(v=>rotate(q,v))
 eye=add(center,mul(basis[2],distance))
 points=world.map(project)
 const [bx,by,bz]=points[P]
 lens={x:bx,y:by,z:bz,unit:focal*horizon/bz}
 points=points.map(lensProject)
 moons=C[selected]?positions(selected,t).map(project):[]

 disk();stars(1);dust(1);hole();stars(-1);dust(-1);finish()
 return {points,moons,rendered}
}
}
