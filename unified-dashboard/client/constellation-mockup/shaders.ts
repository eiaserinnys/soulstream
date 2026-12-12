export const shader0=`#version 300 es
precision highp float;
precision highp sampler3D;
uniform mat3 basis;
uniform vec3 eye;
uniform vec2 res;
uniform float time,F,density;
uniform sampler2D image;
uniform sampler3D field;
uniform sampler2D grainMap;
uniform float shift,shiftY;
vec4 clipPoint(vec3 v){
 return vec4(v.xy*F*2./res-vec2(shift,shiftY)*v.z,0.,-v.z);
}
float fb(vec3 p){
 return dot(vec3(texture(field,p).r,texture(field,p*2.08).r,texture(field,p*4.32).r),vec3(.56,.29,.15));
}
`
export const shader1=`in vec2 uv;
 void main(){
  vec3 p=vec3(uv,.371);
  vec2 curl=texture(field,p).rr-.5;
  curl.y=texture(field,p+vec3(.04,.08,.51)).r-.5;
  p.xy+=.016*curl;
  float a=texture(field,p).r;
  float b=texture(field,p*2.).r;
  float c=texture(field,p*4.).r;
  float d=texture(field,p*8.).r;
  float gas=dot(vec4(a,b,c,d),vec4(.44,.27,.18,.11));
  float ridge=exp(-19.*abs(gas-.48));
  outColor=vec4(gas,ridge,d,1.);
 }`
export const shader2=`in vec2 uv;uniform sampler2D bloom;uniform float pulse;
 void main(){
  vec2 d=uv-.5-vec2(shift,shiftY)*.5;
  float band=floor(gl_FragCoord.y/(3.*density));
  float hash=fract(sin(band*12.9898+floor(time*45.))*43758.5453);
  float shear=step(.94,hash)*(hash-.97)*210.*pulse;
  vec2 p=uv+vec2(shear*density/res.x,0.);
  vec2 edge=d*.0012+vec2(pulse*1.6*density/res.x,0.);
  vec3 c=texture(image,p).rgb;
  c.r=mix(c.r,texture(image,p+edge).r,.18+.47*pulse);
  c.b=mix(c.b,texture(image,p-edge).b,.18+.47*pulse);
  c+=texture(bloom,p).rgb*.35;
  c*=1.13-.96*dot(d,d);
  c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  float luma=dot(c,vec3(.2126,.7152,.0722));
  c=mix(vec3(luma),c,.90-.24*smoothstep(.72,1.,luma));
  c.g=max(c.g,.84*min(c.r,c.b));
  outColor=vec4(pow(clamp(c,0.,1.),vec3(.4545)),1.);
 }`
export const shader3=`
float beams(vec2 d,float sweep){
 float r=length(d),a=atan(d.x,-d.y+.00001)-sweep;
 float v=0.;
 for(int i=0;i<7;i++){
  float k=float(i);
  float axis=(k-3.)*.147+.041*sin(k*2.7+.094*time);
  float b=(a-axis)/(.034+.023*cos(k*7.7+time*.12));
  v+=exp(-b*b)*(.69+.26*cos(k*2.1));
 }
 float m=fb(vec3(a*.31,r*.049-time*.001,.18));
 float n=fb(vec3(a*.89+time*.001,r*.08-time*.002,.54));
 return v*(.22+m)*(.47+n)*exp(-r*1.65)*smoothstep(.01,.17,r);
}
vec2 rays(vec2 screen){
 vec3 center=-eye*basis;
 vec2 p=screen+center.xy/(-min(center.z,-.001))*(-F/res.y);
 float roll=atan(basis[1].x,basis[0].x);
 float core=center.z<-.01?beams(p.yx,.29-roll):0.;
 return vec2(core,beams(screen-vec2(-.26+.24*basis[2].x,.59),.46+.33*basis[2].y));
}
`
export const shader4=`
 layout(location=0) in vec4 seed;
 uniform float focus,bhZ,side;
 out vec3 tint;out float blur;
 void main(){
  vec3 drift=vec3(.045*sin(37.*seed.x+.11*time),time*(.004+.005*seed.w),.055*cos(time*.13+44.*seed.y));
  vec3 local=mod(seed.xyz*6.+drift-eye+3.,6.)-3.;
  vec3 v=local*basis;
  float z=max(.01,-v.z);
  gl_Position=clipPoint(v);
  if((z>bhZ)!=(side>0.)){gl_Position=vec4(3.,3.,3.,1.);gl_PointSize=1.;return;}
  vec2 ray=rays(v.xy*F/(z*res.y));
  float hot=clamp(dot(ray,vec2(2.4,1.9)),0.,1.);
  float coc=abs(z-focus)/z;
  float px=1.6+seed.w*seed.w*2.8+min(coc*2.7,23.);
  gl_PointSize=px*density;
  blur=smoothstep(4.,13.,px);
  float edge=max(max(abs(local.x),abs(local.y)),abs(local.z));
  float fade=(1.-smoothstep(2.3,3.,edge))*smoothstep(.08,.51,z);
  float pulse=.68+.32*sin(time*(.53+seed.x)+seed.y*92.);
  tint=mix(vec3(.68,.75,.84),vec3(.92,.76,.56),smoothstep(.45,1.24,seed.w+hot))*
    fade*pulse*(.24+hot*.92)*max(.036,10./(px*px));
 }`
export const shader5=`in vec3 hue;flat in float tilt;
 void main(){
  vec2 p=gl_PointCoord*2.-1.;
  float c=cos(tilt),s=sin(tilt);
  p=mat2(c,s,-s,c)*p;
  p.y*=1.24+2.6*abs(c);
  float r=length(p);
  float arms=.5+.5*cos(atan(p.y,p.x+.00001)*2.+log(.08+r)*6.+tilt);
  float grain=texture(field,vec3(p*.49,tilt)).r;
  float halo=exp(-r*4.)*(.23+arms*arms*(.34+grain));
  vec3 light=hue*halo*.19+vec3(1.,.92,.80)*exp(-r*18.)*.68;
  outColor=vec4(light*(1.-smoothstep(.68,1.,r)),0.);
 }`
export const shader6=`
uniform float haze;
vec3 ether(vec3 ray,float light){
 vec3 fog=vec3(0.);
 for(int i=0;i<3;i++){
  float layer=float(i);
  vec3 p=(eye+ray*(1.28+layer*2.35))*.32+vec3(.002*time,.34*layer,.001*time);
  float curl=textureLod(field,p*.072,1.).r;
  vec2 grain=textureLod(grainMap,p.xz*.27+p.y*vec2(.14,.31)+curl*.11,1.+layer).rg;
  float mist=textureLod(field,p*.155+vec3(grain*.024,curl*.053),.6).r;
  float vein=exp(-21.*abs(mist+.21*grain.g-.72));
  float density=smoothstep(.46,.79,mist*.63+grain.r*.37);
  vec3 tint=mix(vec3(.018,.029,.041),vec3(.063,.042,.022),smoothstep(.42,.71,curl));
  fog+=density*(tint*(.27+vein*.69)+vec3(.048,.051,.056)*vein*(.27+light));
 }
 return fog*haze;
}`
export const shader7=`in vec2 uv;
 void main(){
  vec2 screen=(uv-.5-vec2(shift,shiftY)*.5)*res/res.y;
  vec3 n=basis*normalize(vec3((uv-.5-vec2(shift,shiftY)*.5)*res,-F));
  float f=fb(n*.071+.35);
  float g=fb(n*.164+f*.036);
  float h=fb(n*.67+g*.037);
  float dust=fb(n*1.5+g*.11);
  float arc=n.y+.46*n.x+.51+.29*(f-.5)+.095*(g-.5);
  float band=exp(-abs(arc)*6.);
  float wisps=pow(max(0.,g*.69+h*.46+dust*.19-.28),2.);
  float ridge=exp(-17.*abs(g+.31*h-.66));
  float cloud=(.11+f*f*1.5+band*1.5)*wisps;
  float pigment=fb(n*.034+.7);
  vec3 base=mix(vec3(.024,.040,.058),vec3(.076,.042,.022),smoothstep(.4,.7,pigment));
  base=mix(base,vec3(.052,.024,.016),.66*smoothstep(.51,.78,f+.17*(h-.5)));
  base=mix(base,vec3(.076,.042,.022),smoothstep(.65,.86,g+.09*band));
  vec3 sky=vec3(.0008,.0010,.0014)+base*cloud*(.39+ridge*.32);
  sky+=band*vec3(.024,.032,.043)*wisps*(.32+dust);
  vec2 ray=rays(screen);
  sky+=ray.x*vec3(.068,.052,.030)+ray.y*vec3(.024,.034,.046);
  vec3 grain=texture(grainMap,n.xy*.84+n.z*vec2(.37,.47)).rgb;
  sky*=.62+.53*grain.r+.32*grain.g+.08*grain.b;
  outColor=vec4(sky+ether(n,ray.x+ray.y),1.);
 }`
export const shader8=`in vec4 color;
 flat in float mode;
 in vec3 offset;
 void main(){
  vec2 u=gl_PointCoord*2.-1.;
  float r=dot(u,u);
  if(r>1.)discard;
  float fall=1.-r;
  if(mode<1.5){
   float glow=exp(-4.6*r)*fall;
   outColor=vec4(color.rgb*glow,0.);
  }else{
   float a=offset.x*4.9;
   vec2 st=offset.yz+mat2(cos(a),sin(a),-sin(a),cos(a))*u*.094;
   float lod=log2(max(length(dFdx(st)),length(dFdy(st)))*1024.);
   vec2 grain=textureLod(grainMap,st,lod).rg;
   vec2 fine=textureLod(grainMap,st*3.47+offset.xy,lod+1.795).rg;
   float n=.028+.54*grain.r+.22*fine.r+.20*grain.g+.095*fine.g;
   float falloff=fall*fall*fall*n*n*n*5.2;
   outColor=mode==3.?vec4(0.,0.,0.,min(.95,falloff*color.r)):vec4(color.rgb*falloff,0.);
  }
 }`
export const shader9=`layout(location=0) in vec4 pos;
 layout(location=1) in vec4 tint;
 out vec4 color;flat out float mode;out vec3 offset;
 void main(){
  float r=pos.y;
  float a=pos.x+time*(.0112/(.17+r*r));
  mode=tint.w;
  vec3 p=vec3(cos(a)*r,pos.z,sin(a)*r);
  vec3 v=(mode==0.?pos.xyz:p-eye)*basis;
  float z=-v.z;
  gl_Position=clipPoint(v);
  float scale=F/max(.01,z);
  float d=mode<1.5?pos.w*density*clamp(scale*1.4/(360.*density),.76,2.1):pos.w*scale;
  if(mode==0.)d=pos.w*density;
  gl_PointSize=clamp(d,1.,(mode>1.5?132.:85.)*density);
  float intensity=mode==0.?.89+.11*sin(time*1.6+pos.x*213.):smoothstep(.02,.23,z);
  if(mode==3.)intensity*=mix(.12,1.,smoothstep(-.05,.05,dot(p,basis[2])));
  color=vec4(tint.rgb*intensity,1.);
  offset=pos.xyz*5.;
 }`
export const shader10=`layout(location=0) in vec4 pos;
 layout(location=1) in vec4 tint;
 uniform vec3 velocity;
 uniform float speed;
 out float tail;
 void main(){
  float r=pos.y,a=pos.x+time*(.0112/(.17+r*r));
  vec3 v=(tint.w==0.?pos.xyz:vec3(cos(a)*r,pos.z,sin(a)*r)-eye)*basis;
  float z=max(.01,-v.z);
  vec3 delta=velocity*basis;
  vec2 flow=-(delta.xy+v.xy/z*delta.z)*F/max(z,.6);
  float span=min(length(flow)*.19,res.y*.24)*speed;
  gl_Position=clipPoint(v);
  gl_Position.xy-=flow/max(length(flow),.001)*span*2./res*z*(1.-float(gl_VertexID));
  tail=float(gl_VertexID)*sqrt(speed*min(1.7,tint.g*2.7));
 }`
export const shader11=`in vec2 uv;
 uniform vec4 gravity;
 void main(){
  vec3 bg=texture(image,uv).rgb;
  vec3 ray=basis*normalize(vec3((uv-.5-vec2(shift,shiftY)*.5)*res,-F));
  const float radiusScale=0.0203;
  vec3 ro=eye/radiusScale;
  float along=-dot(ro,ray);
  vec3 impact=ro+along*ray;
  float b=length(impact);
  vec2 rel=uv*res-gravity.xy;
  float rho=length(rel)/gravity.z;
  if(gravity.z<=0.||rho>=34.||along<=0.){outColor=vec4(bg,1.);return;}
  vec2 deflect=(impact*basis).xy;
  float cover=1.-smoothstep(20.,34.,rho);
  vec3 pos=ro+ray*max(0.,along-sqrt(max(0.,256.-b*b)));
  vec3 dir=ray;
  vec3 light=vec3(0.);
  float trans=1.;
  float h2=b*b;
  float radius=length(pos);
  bool nearView=along<60.;
  if(b<12.)for(int j=0;j<168;j++){
   if(radius<1.035){trans=0.;break;}
   if(radius>16.1)break;
   float stepLen=(nearView?.085:.102)*radius;
   if(abs(pos.y)<.2*radius&&radius>2.1&&radius<11.)stepLen=(nearView?.019:.031)*radius;
   vec3 mid=pos+dir*stepLen*.5;
   float m=length(mid);
   vec3 acc=-1.5*h2*mid/(m*m*m*m*m);
   pos+=stepLen*(dir+.5*acc*stepLen);
   dir+=acc*stepLen;
   radius=length(pos);
   float r=length(pos.xz);
   float height=abs(pos.y)/(.034*r+.014);
   if(height<3.&&r>1.65&&r<10.8){
    float plunge=1.-smoothstep(1.65,3.3,r);
    float angle=atan(pos.z,pos.x)+time*3.1/pow(r,1.5)+3.6*log(r)+plunge*2.8;
    vec2 polar=vec2(cos(angle),sin(angle));
    vec3 local=vec3(polar*.096,r*.137);
    float shear=textureLod(field,local*.56,0.).r-.5;
    local.z+=shear*.026+.006*pos.y;
    float n=dot(vec3(textureLod(field,local,0.).r,textureLod(field,local*2.37,0.).r,textureLod(field,local*5.2,0.).r),vec3(.5,.31,.19));
    float thread=exp(-15.*abs(n-.57));
    float stream=.12+1.56*n*n+.59*thread+.64*smoothstep(.57,.84,n);
    float edge=(.14*smoothstep(1.65,3.,r)+.86*smoothstep(2.94,3.68,r))*(1.-smoothstep(5.,10.8,r));
    float beam=dot(normalize(dir.xz+vec2(.0001)),vec2(-pos.z,pos.x)/r);
    float intensity=pow(1.+.49*beam,2.7)*pow(4./r,2.);
    float opacity=1.-exp(-exp(-height*height)*edge*stepLen*(.48+4.*n*n));
    float heat=beam-.42*smoothstep(3.8,10.8,r);
    vec3 temp=mix(vec3(.76,.26,.08),vec3(1.,.72,.40),smoothstep(-1.,0.,heat));
    temp=mix(temp,vec3(1.,.95,.86),smoothstep(0.,1.,heat));
    light+=trans*opacity*temp*intensity*stream*.57*(.28+3.95*n*n)/(1.+.26*intensity);
    trans*=1.-opacity;
   }
  }
  if(trans>0.){

   vec3 exitRay=normalize(dir)*basis;
   vec2 projected=.5+vec2(shift,shiftY)*.5+exitRay.xy*F/(res*max(.001,-exitRay.z));
   vec2 imageUV=uv-rel/res*(gravity.w*cover/max(.01,rho*rho));
   float nearRay=1.-smoothstep(2.9,4.2,b);
   vec2 sampleUV=mix(imageUV,projected,nearRay);
   vec2 edge=min(sampleUV,1.-sampleUV);
   float valid=smoothstep(0.,.04,min(edge.x,edge.y))*mix(1.,smoothstep(0.,.13,-exitRay.z),nearRay);
   vec3 escaped=textureLod(image,clamp(sampleUV,.001,.999),0.).rgb;
   if(valid<1.){
    vec3 n=normalize(mix(basis*normalize(vec3((imageUV-.5-vec2(shift,shiftY)*.5)*res,-F)),normalize(dir),nearRay));
    vec3 cells=n*180.;
    float hash=fract(sin(dot(floor(cells),vec3(72.75,35.42,91.3)))*24893.);
    float star=smoothstep(.934,1.,hash)*exp(-25.*dot(fract(cells)-.5,fract(cells)-.5));
    float gas=textureLod(field,.13*n,0.).r;
    float band=exp(-abs(n.y+.27*n.z+.17*(gas-.5))*9.);
    escaped=mix(vec3(.016,.022,.028)*gas+vec3(.27,.20,.13)*band*gas*gas+vec3(.87,.93,1.)*star+ether(n,band),escaped,valid);
   }
   bg=escaped;
  }
  float ring=abs(b-2.598);
  float aa=clamp(along/F,.003,.16);
  vec3 amber=vec3(1.,.72,.38);
  float primary=exp(-ring/(.013+.49*aa));
  float secondary=exp(-abs(b-2.546)/(.005+.37*aa));
  light+=amber*(1.85*primary+.83*secondary+.22*exp(-ring*6.)+.048*exp(-ring*.85));
  light+=amber*.23*exp(-abs(deflect.y)*7.-b*.23)*smoothstep(2.5,2.8,b);
  outColor=vec4(light+bg*trans,1.);
 }`
export const shader12=`in vec4 color;in vec4 lighting;flat in float mode;in float depth;uniform float bhZ,side;
 void main(){
  if((depth>bhZ)!=(side>0.))discard;
  if(mode==0.){outColor=vec4(color.rgb,0.);return;}
  vec2 u=(gl_PointCoord*2.-1.)*vec2(1.,-1.);
  float d=length(u);
  if(d>1.)discard;
  if(mode==1.){
   float angle=lighting.x;
   vec2 xy=abs(mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*u);
   float size=lighting.w;
   float r=d/size;
   vec3 normal=vec3(u/size,sqrt(max(0.,1.-r*r)));
   float n=fb(normal*.073+vec3(time*.021,0.,0.));
   float surface=(1.-smoothstep(.87,1.04,r))*(.35+4.4*n*n*n);
   float corona=exp(-abs(r-.95)*2.1)*(.2+n)+.51*exp(-r*.56);
   float rays=exp(-min(xy.x,xy.y)*210.)*pow(1.-d,3.8)+.39*exp(-xy.y*310.-xy.x*4.);
   float pulse=1.+.055*sin(time*2.7+color.g*4.);
   float peak=max(color.r,max(color.g,color.b));
   vec3 core=mix(color.rgb,vec3(1.,.96,.90)*peak,.42+.45*normal.z);
   vec3 c=(core*surface+color.rgb*(corona*.76+rays))*pulse;
   outColor=vec4(c+vec3(.25*surface*max(0.,1.-r)),clamp(surface,0.,1.));return;
  }
  float r=d*2.45;
  vec3 norm=vec3(u*2.45,sqrt(max(0.,1.-r*r)));
  float limb=pow(1.-norm.z,2.4);
  float mask=1.-smoothstep(.87,1.05,r);
  float sun=max(0.,dot(norm,lighting.xyz));
  vec3 c=color.rgb*(mask*(.082+1.54*sun+limb*.63)+exp(-d*4.6)*(mode==3.?1.1:.28));
  if(lighting.w>0.)c+=vec3(.76,.86,.95)*exp(-abs(d-.85)*42.);
  outColor=vec4(c,mask);
 }`
export const shader13=`layout(location=0) in vec4 pos;
 layout(location=1) in vec4 tint;
 layout(location=2) in vec4 light;
 out vec4 color;out vec4 lighting;flat out float mode;out float depth;
 void main(){
  vec3 v=(pos.xyz-eye)*basis;
  float z=-v.z;
  gl_Position=clipPoint(v);
  mode=tint.w;depth=pos.w<0.?0.:z;
  float px=abs(pos.w)*F/max(.005,z);
  gl_PointSize=mode==1.?clamp(px,48.*density,560.*density):mode==0.?1.:clamp(px,5.*density,144.*density);
  lighting=mode==1.?light:vec4(light.xyz*basis,light.w);
  color=tint;
 }`