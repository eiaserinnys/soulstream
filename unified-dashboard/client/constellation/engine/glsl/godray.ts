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
  float w=halo*max(1.,t/s);
  float d=abs(dot(vec2(-axis.y,axis.x),p));
  float cone=(1.-smoothstep(.68*w,1.35*w,d))*smoothstep(.25*body.z,1.35*body.z,behind);
  cone*=smoothstep(3.*u,3.035*u,s)*(1.-smoothstep(2.1*s,3.4*s,t));
  shadow=max(shadow,body.w*cone);
 }
 float edge=1.-smoothstep(.935*reach,reach,r);
 float light=.088*(.085+.915*rays)*smoothstep(2.6*u,4.2*u,r);
 light*=1.-smoothstep(.4*reach,.94*reach,r);
 outColor=edge*vec4(vec3(1.,.82,.58)*light*(1.-shadow),shadow);
}`;
