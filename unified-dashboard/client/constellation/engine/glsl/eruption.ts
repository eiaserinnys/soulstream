import { SPAN } from "../math";

export const BEAM_RANGE = 1.85;

export const ERUPTION_SHARED = `uniform vec3 burstPos;
uniform float phase,kind;
const float scale=${SPAN};
const vec3 hot=vec3(1.,.945,.84),ice=vec3(.39,.645,.89),copper=vec3(1.,.48,.19);
float pulse(float u){return smoothstep(.19,.31,u)*(1.-smoothstep(.42,.99,u));}
float front(float u){return pow(max(0.,(u-.21)/.79),.67);}`;

export const DISC_FRAGMENT = `${ERUPTION_SHARED}
in vec2 local;
uniform sampler2D extinction;
uniform int count;
uniform vec4 blockers[32];
float visibility(vec2 dir,float r,float angle){
 float shade=texture(extinction,vec2(angle/6.2831853+.5,r/${BEAM_RANGE})).r;
 for(int i=0;i<32;i++){
  if(i>=count)break;
  vec4 body=blockers[i];
  float s=dot(body.xz,dir);
  if(s<=0.||s>=r)continue;
  vec3 delta=body.xyz-vec3(dir.x,0.,dir.y)*s;
  float penumbra=.003+.015*(r-s);
  float dark=1.-smoothstep(.52*body.w,body.w+penumbra,length(delta));
  shade*=1.-.985*dark*smoothstep(0.,body.w,r-s);
 }
 return shade;
}
void main(){
 float r=max(length(local),.00001),u=phase;
 vec2 dir=local/r;
 float angle=atan(local.y,local.x);
 float wave=front(u),power=pulse(u);
 bool born=kind<.5,dead=kind>1.5;
 float aa=min(.025,fwidth(r));
 float reach=1.-smoothstep(1.16,${BEAM_RANGE},r);
 float spread=visibility(dir,r,angle);
 float foot=length(fwidth(dir))*64.;
 float fil=textureLod(field,vec3(dir*.68,.5+u*.026),max(0.,log2(foot*.68))).r;
 float split=textureLod(field,vec3(dir*2.7,.1+u*.04),max(0.,log2(foot*2.7))).r;
 float fan=pow(.51*fil+.49*split,3.);
 vec2 uv=local*.18+burstPos.xz*.11;
 vec2 fog=textureLod(grainMap,uv,1.).rg;
 float rays=(.060+.66*fan)*exp(-1.22*r)*reach*spread;
 rays*=.54+.81*fog.x+.39*fog.y;
 vec3 c=mix(ice,hot,.36+.6*fil)*rays*power*(dead?1.24:born?1.:.64);
 float twist=angle+5.6*log(.09+r)-u*8.;
 vec2 flow=vec2(cos(twist),sin(twist));
 vec2 knots=textureLod(grainMap,flow*.017+vec2(r*.127,u*.06),.6).rg;
 float lace=.36+.55*knots.x+.55*knots.y;
 if(born){
  float collapsing=max(0.,1.-u/.29);
  float stream=exp(-abs(r-.55*collapsing)*9.)*pow(lace,3.);
  float spiral=pow(.5+.5*cos(twist*4.+knots.x*3.),3.);
  c+=mix(ice,copper,spiral)*stream*(.22+spiral)*smoothstep(0.,.09,u)*(1.-smoothstep(.22,.34,u));
 }
 float radius=wave*(dead?1.14:born?.92:.74);
 for(int i=0;i<3;i++){
  if(i>0&&!dead&&(!born||i>1))break;
  float order=float(i);
  float dist=r-radius*(1.-order*.19)+(.5-knots.x)*(.011+wave*.035);
  float width=.0035+.006*wave+aa*.65;
  float line=exp(-abs(dist)/width)+.23*exp(-abs(dist)*33.);
  vec3 tint=mix(dead?copper:ice,hot,.33+.5*knots.y);
  c+=tint*power*lace*line*(.27+.92*spread)/(1.+order);
 }
 outColor=vec4(c,0.);
}`;

export const DISC_VERTEX = `${ERUPTION_SHARED}
out vec2 local;
void main(){
 float a=6.2831853*float(gl_VertexID-1)/192.;
 local=gl_VertexID==0?vec2(0.):vec2(cos(a),sin(a))*${BEAM_RANGE};
 gl_Position=clipPoint((burstPos+scale*vec3(local.x,0.,local.y)-eye)*basis);
}`;

export const PLASMA_FRAGMENT = `${ERUPTION_SHARED}
in vec2 uv;
void main(){
 vec3 ray=basis*normalize(vec3((uv-.5-vec2(shift,shiftY)*.5)*res,-F));
 vec3 ro=(eye-burstPos)/scale;
 float along=-dot(ro,ray);
 vec3 closest=ro+along*ray;
 float d=length(closest),u=phase,power=pulse(u);
 if(along<0.||d>.86)discard;
 float flash=exp(-abs(u-.307)*12.);
 vec3 c=hot*(8.*exp(-105.*d)+.95*exp(-20.*d))*(flash+power*.36);
 if(kind<.5){
  float s=-dot(ro.xz,ray.xz)/max(.0001,dot(ray.xz,ray.xz));
  vec3 p=ro+s*ray;
  float h=abs(p.y),r=length(p.xz);
  float j=h/(.025+.58*smoothstep(.19,.42,u));
  float width=.004+.025*h;
  float cloud=textureLod(field,vec3(p.xz*.31,h*.29-u*.34),0.).r;
  float beam=exp(-r/width)*2.8+.28*exp(-r/(width*4.));
  c+=mix(ice,hot,exp(-r/width))*beam*(.62+cloud)*(1.-smoothstep(.03,1.,j))*power;
 }else if(kind>1.5){
  float bubble=.68*front(u);
  float bound=bubble*1.19;
  if(d<bound&&bubble>.001){
   float halfChord=sqrt(bound*bound-d*d);
   vec3 shell=vec3(0.);
   for(int i=0;i<20;i++){
    vec3 p=closest+ray*halfChord*((float(i)+.5)*.1-1.);
    vec3 uvw=p/bubble;
    float cloud=textureLod(field,uvw*.042+.14,0.).r;
    float wisps=textureLod(field,uvw*.19+.032*cloud-u*.018,0.).r;
    float skin=length(uvw)-.88+.18*(cloud-.5)+.07*(wisps-.5);
    shell+=mix(copper,ice,cloud*cloud)*exp(-abs(skin)*16.)*pow(.35+wisps,3.);
   }
   c+=shell*(.128*halfChord/bubble)*smoothstep(.21,.32,u)*(1.-smoothstep(.58,1.,u));
  }
 }
 outColor=vec4(c*(1.-smoothstep(.87,1.,u)),0.);
}`;
