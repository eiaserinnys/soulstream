export const SOLAR_FRAGMENT = `in vec4 color;in vec4 lighting;flat in float mode;in float depth;uniform float bhZ,side;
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
  outColor=vec4(c+vec3(.25*surface*max(0.,1.-r)*lighting.y),clamp(surface,0.,1.)*lighting.y);return;
 }
 float r=d*2.45;
 vec3 norm=vec3(u*2.45,sqrt(max(0.,1.-r*r)));
 float limb=pow(1.-norm.z,2.4);
 float mask=1.-smoothstep(.87,1.05,r);
 float sun=max(0.,dot(norm,lighting.xyz));
 vec3 c=color.rgb*(mask*(.082+1.54*sun+limb*.63)+exp(-d*4.6)*mix(.28,1.1,mode-2.));
 c+=lighting.w*vec3(.76,.86,.95)*exp(-abs(d-.85)*42.);
 outColor=vec4(c,mask);
}`;

export const SOLAR_VERTEX = `layout(location=0) in vec4 pos;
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
}`;
