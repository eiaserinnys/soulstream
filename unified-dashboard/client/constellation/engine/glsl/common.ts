export const RAY_COUNT = 7;

export const HEADER = `#version 300 es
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
`;

export const QUAD_VERTEX = `out vec2 uv;
void main(){
 uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(uv*2.-1.,0.,1.);
}`;

export const SHAFTS = `
float beams(vec2 d,float sweep){
 float r=length(d),a=atan(d.x,-d.y+.00001)-sweep;
 float v=0.;
 for(int i=0;i<${RAY_COUNT};i++){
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
`;

export const AETHER = `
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
}`;
