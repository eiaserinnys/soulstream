export const STARDUST_FRAGMENT = `in vec3 tint;in float blur;
void main(){
 vec2 p=gl_PointCoord*2.-1.;
 float d=dot(p,p);
 float disc=(1.-smoothstep(.67,1.,d))*(.48+.52*smoothstep(.38,.82,d));
 outColor=vec4(tint*mix(exp(-4.2*d),disc,blur),0.);
}`;

export const STARDUST_VERTEX = `layout(location=0) in vec4 seed;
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
}`;

export const DISTANT_FRAGMENT = `in vec3 hue;flat in float tilt;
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
}`;

export const DISTANT_VERTEX = `layout(location=0) in vec4 seed;
out vec3 hue;flat out float tilt;
void main(){
 vec3 v=seed.xyz*basis;
 gl_Position=clipPoint(v);
 gl_PointSize=clamp(F*.081,24.*density,106.*density)*(.44+.56*seed.w);
 tilt=seed.w*43.;
 hue=mix(vec3(.56,.68,.84),vec3(.92,.75,.52),seed.w);
}`;
