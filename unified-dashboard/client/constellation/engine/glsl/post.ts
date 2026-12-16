export const GRAIN_FRAGMENT = `in vec2 uv;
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
}`;

export const BLUR_FRAGMENT = `in vec2 uv;
uniform float threshold,gain;
void main(){
 vec2 s=vec2(.88,.88)/vec2(textureSize(image,0));
 vec3 c=(texture(image,uv+s).rgb+texture(image,uv-s).rgb+texture(image,uv+vec2(s.x,-s.y)).rgb+texture(image,uv+vec2(-s.x,s.y)).rgb)*.25;
 float m=max(c.r,max(c.g,c.b));
 outColor=vec4(c*gain*smoothstep(threshold,threshold+.14,m),1.);
}`;

export const FINISH_FRAGMENT = `in vec2 uv;uniform sampler2D bloom;uniform float pulse;
uniform sampler2D rayMap;
uniform float rayStrength;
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
 if(rayStrength>0.){
  vec4 rays=texture(rayMap,p);
  float shade=.92*(1.-smoothstep(.4,1.35,max(c.r,max(c.g,c.b))));
  c=c*(1.-rays.a*shade*rayStrength)+rays.rgb*rayStrength;
 }
 c*=1.13-.96*dot(d,d);
 c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
 float luma=dot(c,vec3(.2126,.7152,.0722));
 c=mix(vec3(luma),c,.90-.24*smoothstep(.72,1.,luma));
 c.g=max(c.g,.84*min(c.r,c.b));
 outColor=vec4(pow(clamp(c,0.,1.),vec3(.4545)),1.);
}`;
