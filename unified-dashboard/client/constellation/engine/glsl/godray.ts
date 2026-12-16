import { SHADOW_START } from "../lens";

export const GODRAY_FRAGMENT = `in vec2 uv;
uniform vec2 sourcePx,scalePx;
uniform int circleCount;
uniform vec4 circles[24];
void main(){
 vec2 p=uv*res-sourcePx;
 float r=length(p),u=scalePx.x,reach=scalePx.y;
 if(r>=reach || r<2.6*u){outColor=vec4(0.);return;}
 vec2 dir=p/r;
 float fan=fb(vec3(dir*.14,time*.004));
 float rays=smoothstep(.445,.79,fan);
 float shadow=0.;
 for(int i=0;i<circleCount;i++){
  vec4 body=circles[i];
  vec2 axis=body.xy-sourcePx;
  float s=length(axis);
  axis/=s;
  float t=dot(axis,p);
  float behind=t-s;
  float halo=min(.115*s,1.8*body.z);
  float head=smoothstep(0.,2.*halo,behind);
  float w=halo*max(1.,t/s)*mix(.42,1.,head);
  float d=abs(dot(vec2(-axis.y,axis.x),p));
  float cone=(1.-smoothstep(.62*w,1.35*w,d))*head;
  float glare=smoothstep(8.*density,16.*density,body.z);
  cone*=1.-glare*.9*(1.-smoothstep(0.,18.*body.z,behind));
  cone*=smoothstep(${SHADOW_START}.0*u,3.*u,s)*(1.-smoothstep(1.75*s,3.4*s,t));
  shadow=max(shadow,body.w*cone);
 }
 shadow*=1.-smoothstep(.38*reach,.85*reach,r);
 float edge=1.-smoothstep(.935*reach,reach,r);
 float light=.088*(.085+.915*rays)*smoothstep(2.6*u,4.2*u,r);
 light*=1.-smoothstep(.4*reach,.94*reach,r);
 outColor=edge*vec4(vec3(1.,.82,.58)*light*(1.-shadow),shadow);
}`;

export const SHADOW_FRAGMENT = `in vec2 uv;
uniform vec2 sourcePx;
uniform float unitPx,rayStrength;
void main(){
 vec2 p=uv*res-sourcePx;
 float r=max(length(p),.01);
 float primaryRadius=.5*(r+sqrt(r*r+4.*32.*unitPx*unitPx));
 vec2 samplePx=sourcePx+p*(primaryRadius/r);
 float shadow=texture(image,samplePx/res).a;
 outColor=vec4(0.,0.,0.,.98*rayStrength*shadow);
}`;
