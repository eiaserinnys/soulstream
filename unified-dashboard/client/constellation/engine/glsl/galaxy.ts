import { AETHER, SHAFTS } from "./common";

export const OMEGA_GALAXY = "(.0112/(.17+r*r))";

export const SKY_FRAGMENT = `${SHAFTS}${AETHER}
in vec2 uv;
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
}`;

export const CLOUD_FRAGMENT = `in vec4 color;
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
}`;

export const CLOUD_VERTEX = `layout(location=0) in vec4 pos;
layout(location=1) in vec4 tint;
out vec4 color;flat out float mode;out vec3 offset;
void main(){
 float r=pos.y;
 float a=pos.x+time*${OMEGA_GALAXY};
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
}`;

export const WARP_FRAGMENT = `in float tail;
void main(){
 vec3 c=mix(vec3(.29,.49,.73),vec3(1.,.96,.89),tail);
 outColor=vec4(c*tail*tail*.72,0.);
}`;

export const WARP_VERTEX = `layout(location=0) in vec4 pos;
layout(location=1) in vec4 tint;
uniform vec3 velocity;
uniform float speed;
out float tail;
void main(){
 float r=pos.y,a=pos.x+time*${OMEGA_GALAXY};
 vec3 v=(tint.w==0.?pos.xyz:vec3(cos(a)*r,pos.z,sin(a)*r)-eye)*basis;
 float z=max(.01,-v.z);
 vec3 delta=velocity*basis;
 vec2 flow=-(delta.xy+v.xy/z*delta.z)*F/max(z,.6);
 float span=min(length(flow)*.19,res.y*.24)*speed;
 gl_Position=clipPoint(v);
 gl_Position.xy-=flow/max(length(flow),.001)*span*2./res*z*(1.-float(gl_VertexID));
 tail=float(gl_VertexID)*sqrt(speed*min(1.7,tint.g*2.7));
}`;
