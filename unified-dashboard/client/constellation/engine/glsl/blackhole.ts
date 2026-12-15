import { SPAN } from "../math";
import { AETHER } from "./common";

export const HORIZON = 0.0145 * SPAN;

export const LENS_FRAGMENT = `${AETHER}
in vec2 uv;
uniform vec4 gravity;
uniform float strength;
void main(){
 vec3 base=texture(image,uv).rgb;
 vec3 bg=base;
 vec3 ray=basis*normalize(vec3((uv-.5-vec2(shift,shiftY)*.5)*res,-F));
 const float radiusScale=${HORIZON};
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
  valid=mix(1.,valid,cover);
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
 outColor=vec4(mix(base,light+bg*trans,strength),1.);
}`;
