export const GODRAY_FRAGMENT = `in vec2 uv;
uniform vec2 sourcePx,scalePx;
uniform int circleCount;
uniform vec4 circles[24];
void main(){
 vec2 p=uv*res-sourcePx;
 float r=length(p),u=scalePx.x,reach=scalePx.y;
 vec2 dir=p/max(.001,r);
 float fan=fb(vec3(dir*.31,time*.004));
 float rays=smoothstep(.29,.76,fan);
 float shadow=0.;
 for(int i=0;i<circleCount;i++){
  vec4 body=circles[i];
  vec2 axis=body.xy-sourcePx;
  float s=length(axis);
  axis/=s;
  float t=dot(axis,p);
  float behind=t-s;
  float w=body.z*max(1.,t/s)+.02*max(0.,behind);
  float d=abs(dot(vec2(-axis.y,axis.x),p));
  float cone=(1.-smoothstep(.42*w,1.45*w,d))*smoothstep(0.,body.z,behind);
  cone*=smoothstep(3.*u,4.*u,s)*exp(-max(0.,behind)/reach);
  shadow=max(shadow,body.w*cone);
 }
 float light=.12*rays*exp(-r/reach)*smoothstep(2.6*u,6.*u,r);
 outColor=vec4(vec3(1.,.82,.58)*light*(1.-shadow),shadow);
}`;
