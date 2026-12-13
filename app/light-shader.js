/* A single-pass linear-position, sRGB display-referred compositor. Inputs hold
   premultiplied sRGB, except the two single-channel relative depth textures.
   The full-resolution source is always used, including when the preview is small. */
window.LensProgram = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 uv;
out vec4 outColor;
uniform sampler2D sceneTex, subjectTex, depthTex, shapeTex, frontTex, toneTex;
uniform mat3 toScene, toActor;
uniform vec2 docSize, sourceSize, actorSize, direction, point, lightSource;
uniform vec3 sky, bounce, sceneInfo, subjectInfo;
uniform vec4 box, portrait, lens, grade, extra, contour;
uniform vec3 contactA, contactB;
uniform vec2 facePos, faceSize, localLight, flipDir;
uniform float strength,opacity,overlap,floorLevel,exposure,whiteLevel,volume;
uniform int styleId;
uniform bool hasDepth,hasShape,frontPaint,tonePaint,grounded,before;
const vec3 lum=vec3(.2126,.7152,.0722);
const float minAlpha=.002;
float sat(float x){return clamp(x,0.,1.);}
vec3 sat(vec3 x){return clamp(x,vec3(0.),vec3(1.));}
float sq(float x){return x*x;}
float luma(vec3 c){return dot(c,lum);}
float gaussian(vec2 d){return exp(-dot(d,d));}
float inside(vec2 p){return step(0.,min(p.x,p.y))*step(max(p.x,p.y),1.);}
float noise(vec2 p) {
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
vec3 straight(vec4 c){return c.rgb/max(c.a,minAlpha);}
float alphaAt(vec2 p,float lod) {
  // Clamp at the source frame. A cropped arm or waist isn't a lit silhouette.
  return textureLod(subjectTex,p,max(0.,lod)).a;
}
vec4 sceneAt(vec2 p,float lod) {
  return textureLod(sceneTex,p,max(0.,lod));
}
vec2 slope(vec2 q,vec2 s,float level,float mid) {
  vec2 x=vec2(s.x,0.),y=vec2(0.,s.y);
  vec4 a=vec4(alphaAt(q-x,level),alphaAt(q+x,level),alphaAt(q-y,level),alphaAt(q+y,level));
  vec2 g=vec2(a.x-a.y,a.z-a.w);
  if(hasShape) {
    vec4 z=vec4(textureLod(shapeTex,q-x,0.).r,textureLod(shapeTex,q+x,0.).r,
      textureLod(shapeTex,q-y,0.).r,textureLod(shapeTex,q+y,0.).r);
    vec4 delta=clamp(z-mid,vec4(-.22),vec4(.22))*smoothstep(vec4(.2),vec4(.88),a);
    g+=vec2(delta.x-delta.y,delta.z-delta.w)*2.9;
  }
  return g;
}
float footOcclusion(vec2 pos,vec3 f) {
  float size=max(.009,f.z*.66);
  vec2 v=(pos-f.xy)*vec2(1.,docSize.y/docSize.x)/size;
  return gaussian(v*vec2(1.35,7.4))*.88+gaussian(v*vec2(.73,3.1))*.38;
}
float projectedShadow(vec2 p,float depth) {
  if(!grounded||extra.z<.001)return 0.;
  float aspect=docSize.x/docSize.y;
  vec2 pivot=contactA.y>=contactB.y?contactA.xy:contactB.xy;
  float ht=subjectInfo.z;
  float dy=(p.y-pivot.y)/max(.022,ht);
  float span=.12+.23*abs(direction.y);
  float t=dy/span;
  float contact=max(footOcclusion(p,contactA),footOcclusion(p,contactB));
  float shadow=0.;
  if(t>-.04&&t<1.18) {
    vec2 proj=vec2(p.x+direction.x*ht*t*.52/aspect,pivot.y-ht*t);
    vec2 q=(toActor*vec3(proj,1.)).xy;
    float blur=log2(max(1.,(.012+.053*max(0.,t))*min(actorSize.x,actorSize.y)));
    shadow=alphaAt(q,blur)*inside(q)*smoothstep(-.04,.13,t)*(1.-smoothstep(.38,1.04,t));
    if(hasDepth)shadow*=1.-smoothstep(.12,.27,floorLevel-depth);
  }
  return sat((contact*.94+shadow*(.39+.36*sceneInfo.y))*extra.z);
}
float softMatte(vec2 q,float lod,float alpha,float e) {
  float soft=alphaAt(q,lod+.97);
  // The centre of an opaque stroke stays opaque even with softened edges.
  return mix(alpha,soft,e*mix(.61,.18,smoothstep(.64,1.,alpha)));
}
vec3 relight(vec3 color, vec2 q, float a, float lod, float depth, vec3 surround, out float glow) {
  float ambient=portrait.x, shadow=portrait.y, rim=portrait.z, faceLift=portrait.w;
  float detail=contour.x, grain=contour.y;
  float value=sceneInfo.x, backlit=sceneInfo.y, contrast=sceneInfo.z;
  float lowKey=1.-smoothstep(.012,.213,value);
  vec2 dir=localLight;
  float span=min(actorSize.x*(box.z-box.x),actorSize.y*(box.w-box.y));
  vec2 px=vec2(span)/actorSize;
  float unitLog=log2(max(1.,span));
  float mid=hasShape?textureLod(shapeTex,q,0.).r:.5;
  vec2 n1=slope(q,.016*px,unitLog-5.06,mid);
  vec2 n2=slope(q,.063*px,unitLog-3.31,mid);
  vec2 n3=slope(q,.15*px,unitLog-2.13,mid);
  vec2 inBox=(q-box.xy)/max(box.zw-box.xy,vec2(.0001));
  vec2 f=(q-facePos)/faceSize;
  float face=exp(-dot(f,f)*.74);
  float y=luma(color);
  float skin=smoothstep(.018,.18,color.r-color.b+.02)*smoothstep(.20,.58,y);
  float keepFace=face*(.46+.54*skin);
  vec2 broad=(inBox-.5)*vec2(1.78,.78);
  float lateral=dot(broad,dir);
  float cheek=dot(clamp(f,vec2(-1.2),vec2(1.2)),dir)*face;
  vec2 normal=n1*.42+n2*.59+n3*.23;
  float shape=dot(normal,dir);
  float baseFacing=.47*lateral+.43*cheek;
  float facing=mix(baseFacing,baseFacing*.62+shape*.84,volume);
  float light=smoothstep(-.26,1.01,facing);
  float key=smoothstep(.12,1.15,facing);
  float grazing=smoothstep(.18,1.25,shape+.11*cheek);
  // Different sampling distances separate fine flyaways from broad shoulders.
  vec2 ray=dir*px;
  float fine=1.-alphaAt(q+ray*.0043,max(lod,unitLog-8.53));
  float edge=1.-alphaAt(q+ray*.0155,max(lod,unitLog-6.64));
  float wrap=1.-alphaAt(q+ray*.055,max(lod,unitLog-4.43));
  float exposureToSky=1.-alphaAt(q+ray*.125,unitLog-3.45);
  float reverseEdge=1.-alphaAt(q-ray*.010,max(lod,unitLog-6.65));
  float back=1.-alphaAt(q-ray*.068,unitLog-4.2);
  float opaque=smoothstep(.07,.9,a);
  float litSide=sat(.48+.56*lateral+.26*cheek);
  float visibility=sat(.20+.50*exposureToSky+.32*wrap+.14*litSide);
  float faceOcclusion=1.-.48*keepFace;
  float fringe=pow(sat(fine*.92+edge*.47),1.2)*(.26+.74*visibility);
  float strands=(edge*.33+wrap*.21+grazing*.21)*visibility*faceOcclusion;
  float transmission=pow(sat(wrap*.55+exposureToSky*.45),1.6);
  // Measure light along the ray so the floor-facing edge of a coat can fall into shadow.
  vec2 reach=direction*vec2(docSize.y/docSize.x,1.);
  vec2 beam1=(toScene*vec3(uv+reach*.115,1.)).xy;
  vec2 beam2=(toScene*vec3(uv+reach*.288,1.)).xy;
  float sceneMip=log2(max(sourceSize.x,sourceSize.y));
  float incident=.46*luma(sceneAt(beam1,sceneMip-4.7).rgb)+.54*luma(sceneAt(beam2,sceneMip-4.2).rgb);
  float reachLight=smoothstep(.045,.73,incident);
  float falloff=1.-smoothstep(.14,.89,abs(uv.y-point.y));
  float rel=.32+.34*reachLight+.36*falloff;
  float lamp=smoothstep(.16,.58,max(sky.r,max(sky.g,sky.b))-min(sky.r,min(sky.g,sky.b)));
  float luminous=clamp(.15+whiteLevel*.25+backlit*.89+.28*lamp,.20,1.14)*rel;
  float lineKeep=mix(.62,1.,smoothstep(.01,.35,y));
  float contourLight=(fringe*.97+strands+.14*transmission)*rim*luminous;
  contourLight*=mix(1.,lineKeep,.75*detail)*(.76+.24*opaque);
  float spillBack=reverseEdge*back*(1.-visibility*.62)*rim*(.085+.10*contrast);
  float sourceVal=subjectInfo.x;
  float density=clamp((value+.29)/(sourceVal+.35),.48,1.36);
  float cloudy=sat((value-.38)*1.36);
  float ev=mix(1.,mix(density,1.,.29),ambient)*exp2(exposure*1.04);
  ev*=1.-.285*ambient*lowKey;
  ev*=1.-.17*smoothstep(.28,.75,y)*max(0.,density-.86);
  float dim=(.22+.36*backlit+.18*(1.-value)+.27*lowKey)*(1.-.54*cloudy);
  float shade=mix(1.,1.-dim*(1.-.83*light),shadow);
  float side=clamp(.5*lateral+.31*shape,-.6,.8);
  shade*=1.+side*shadow*(.18+.20*backlit);
  float protect=keepFace*(faceLift-.28);
  shade+=protect*(.22+.15*backlit);
  float split=dot(f,dir)+shape*.50;
  float faceRay=smoothstep(.18,.71,split)*keepFace;
  float occluder=1.-smoothstep(.08,.63,split);
  shade*=1.-keepFace*occluder*shadow*backlit*.38;
  vec3 warmKey=pow(max(sky,vec3(.04)),vec3(1.+.93*backlit));
  warmKey=mix(warmKey,sqrt(max(sky,vec3(0.))),lowKey*.38);
  float neutral=luma(bounce);
  vec3 tint=clamp((bounce-neutral)/max(.15,neutral),vec3(-.5),vec3(.5));
  vec3 shadowTint=1.+tint*ambient*(.36+.19*(1.-light))+.08*ambient*(sky-1.);
  vec3 keyTint=warmKey/max(.36,luma(warmKey));
  vec3 chroma=mix(vec3(1.),keyTint,sat(.09+.67*light+.14*backlit)*ambient);
  vec3 pigment=mix(vec3(y),color,1.-ambient*(.04+.067*(1.-detail))*(1.-keepFace));
  vec3 shaded=pigment*ev*shade*mix(shadowTint,chroma,.22+.71*light);
  shaded+=bounce*(.058+.04*backlit)*ambient*(1.-y)*(1.-.53*light);
  // Broad incident light follows the surface. It tints the hair without
  // washing out low-value ink strokes, the eyes, or embroidery.
  float sunlit=(key*.30+grazing*.23+transmission*.17)*(.24+.76*litSide);
  float gain=(.67+.80*backlit)*(.46*ambient+.56*rim)*luminous;
  shaded+=keyTint*sunlit*gain*(.095+color*.93)*(1.-.27*keepFace);
  shaded+=warmKey*(.038+.23*y)*max(0.,cheek)*gain*keepFace;
  shaded+=warmKey*faceRay*(backlit+.51*lowKey)*gain*(.13+.23*y);
  vec3 bounceKey=mix(normalize(max(bounce,vec3(.05))),surround,.31);
  shaded+=spillBack*bounceKey*1.12;
  // Spectral fill from the opposite half-space: a sign or coloured lamp can
  // light the far cheek while a neutral wall contributes only a soft bounce.
  vec2 back1=(toScene*vec3(uv-reach*.083,1.)).xy;
  vec2 back2=(toScene*vec3(uv-reach*.21,1.)).xy;
  vec3 reflected=.64*sceneAt(back1,sceneMip-4.0).rgb*inside(back1)
                +.36*sceneAt(back2,sceneMip-3.25).rgb*inside(back2);
  float power=max(reflected.r,max(reflected.g,reflected.b));
  float saturated=power-min(reflected.r,min(reflected.g,reflected.b));
  float neon=smoothstep(.15,.56,saturated)*smoothstep(.18,.78,power);
  float oppose=smoothstep(-.08,.78,-facing);
  float rebound=reverseEdge*.64+back*.25+oppose*.38;
  shaded+=reflected*neon*(.86*rebound*rim+.24*ambient*oppose*color)*(1.-.5*keepFace);
  shaded+=reflected*.042*ambient*oppose*(1.-.59*keepFace);
  vec3 edgeColor=mix(warmKey*mix(vec3(1.,.84,.70),vec3(1.),lamp),vec3(1.,.92,.78),.13*fringe);
  shaded+=edgeColor*contourLight*(1.-shaded*.71);
  float aura=transmission*visibility*(.05+.38*lens.x)*rim*backlit;
  shaded+=warmKey*aura*(1.-.34*keepFace)*rel;
  shaded+=sky*(.036*rim*luminous)*sat(wrap+edge)*(.33+.67*litSide);
  // Bring back the character's own small-scale luminance variations.
  vec4 low=textureLod(subjectTex,q,max(lod+1.0,unitLog-6.9));
  float ink=y-luma(straight(low));
  shaded+=ink*(detail-.40)*.20*smoothstep(.68,1.,low.a);
  shaded+=protect*vec3(.040,.026,.021)*(.54+skin);
  float haze=lens.z*(.038+.092*(1.-sceneInfo.z));
  shaded=mix(shaded,surround,haze*(1.-.38*keepFace));
  glow=contourLight;
  return max(shaded,vec3(0.));
}
float rays(vec2 pos,float scale) {
  if(extra.x<.001)return 0.;
  vec2 from=pos-lightSource;
  float bright=0.;
  float radius=length(from*vec2(docSize.x/docSize.y,1.));
  for(int i=0;i<9;i++){
    float stepT=.12+float(i)*.086;
    vec2 s=lightSource+from*stepT;
    vec2 q=(toScene*vec3(s,1.)).xy;
    float b=luma(sceneAt(q,scale-7.55+stepT*1.4).rgb);
    bright+=smoothstep(max(.32,whiteLevel*.65),max(.6,whiteLevel*.98),b);
  }
  bright=bright/9.;
  float vis=sat((.78-radius)*1.4);
  return sq(bright)*vis*(.14+.44*sceneInfo.y)*extra.x;
}
vec3 finishGrade(vec3 c,float subject,float brightness) {
  float amount=grade.x;
  float y=luma(c);
  vec3 toned=c;
  float low=1.-smoothstep(.01,.58,y), high=smoothstep(.24,.92,y);
  if(styleId==0) {
    toned=c*(1.+.064*(1.-y))+.018*sky*high;
    toned+=vec3(-.009,.002,.009)*low;
  } else if(styleId==1) {
    toned=(c-.32)*1.135+.316;
    toned+=vec3(.024,.075,.083)*low+vec3(.069,.011,-.055)*high;
    toned=mix(vec3(luma(toned)),toned,1.09);
  } else if(styleId==2) {
    toned=mix(vec3(y),c,.79)*1.05+vec3(.062,.102,.123);
    toned+=vec3(.008,.040,.017)*sin(sat(y)*3.14159);
    toned-=vec3(.027,.015,.016)*low;
  } else if(styleId==3) {
    toned=c*.915+vec3(.137,.097,.144);
    toned+=vec3(.067,.011,.041)*sin(sat(y)*3.14159);
    toned+=vec3(.037,.014,.00)*high;
  } else if(styleId==4) {
    toned=mix(vec3(y),c,.83)*vec3(.71,.80,1.01)+vec3(.012,.028,.084);
    toned+=vec3(.18,.005,-.066)*high;
    toned-=vec3(.014,.032,.023)*low;
  } else {
    toned=c*vec3(1.11,.989,.855)+vec3(.010,.004,.003);
    toned+=vec3(.108,.031,-.019)*high+vec3(.027,.002,.048)*low;
  }
  c=mix(c,toned,amount);
  vec3 warm=grade.y*vec3(.148,.018,-.164);
  c+=warm*(c+.12)*(.62+.38*high);
  vec2 r=(uv-.5)*1.43;
  float vignette=smoothstep(.08,1.23,dot(r,r));
  float vig=styleId==1||styleId==4?.265:(styleId==2?.018:.134);
  c*=1.-vig*amount*vignette;
  float n=noise(floor(uv*docSize))-.5;
  c+=n*contour.y*.092*(.55+.45*sin(sat(y)*3.14159));
  // A soft shoulder, leaving midtones and black levels untouched.
  vec3 over=max(c-.89,vec3(0.));
  return sat(min(c,vec3(.89))+over/(1.+over*6.45));
}
void main(){
  vec2 b=(toScene*vec3(uv,1.)).xy;
  vec2 q=(toActor*vec3(uv,1.)).xy;
  float sceneScale=log2(max(sourceSize.x,sourceSize.y));
  float sceneLod=max(0.,log2(max(1.,length(fwidth(b)*sourceSize)*.675)));
  float lod=max(0.,log2(max(1.,length(fwidth(q)*actorSize)*.675)));
  vec4 bg=sceneAt(b,sceneLod)*inside(b);
  vec4 raw=textureLod(subjectTex,q,lod)*inside(q);
  float a=raw.a;
  float z=hasDepth?textureLod(depthTex,b,0.).r:.45;
  float occluded=0.;
  if(hasDepth&&overlap>.001) {
    float limit=1.03-.96*overlap;
    float zEdge=smoothstep(limit-.028,limit+.028,z);
    occluded=max(occluded,zEdge*inside(b));
  }
  if(frontPaint){
    float brush=(textureLod(frontTex,b,0.).r*255.-128.)/127.;
    occluded=mix(occluded,step(0.,brush),sat(abs(brush))*inside(b));
  }
  float coverage=(1.-occluded)*opacity;
  vec3 base=straight(bg),fg=straight(raw);
  vec4 original=vec4(bg.rgb*(1.-a*opacity)+raw.rgb*opacity,bg.a*(1.-a*opacity)+a*opacity);
  if(before||strength<=.0001){outColor=original;return;}
  vec4 air=sceneAt(b,sceneScale-4.37);
  vec3 local=straight(air);
  float blur=lens.y;
  float farDist=hasDepth?sat((floorLevel-z)*1.75+.22):.74;
  float soft=blur*(.45+.65*farDist);
  if(soft>.002) {
    float radius=sceneScale+log2(.0006+.017*soft);
    vec3 softBG=straight(sceneAt(b,max(sceneLod,radius)));
    base=mix(base,softBG,sat(soft*2.28)*(1.-.8*occluded));
  }
  float shadow=projectedShadow(uv,z)*coverage;
  base*=1.-shadow*vec3(.77,.73,.66);
  if(a>minAlpha){
    float halo=0.;
    fg=relight(fg,q,a,lod,z,local,halo);
    if(tonePaint){
      float brushLight=clamp((textureLod(toneTex,q,0.).r*255.-128.)/127.,-1.,1.);
      fg=fg*exp2(brushLight*1.39)+max(0.,brushLight)*sky*(.10+.08*luma(fg));
    }
    if(hasDepth&&overlap>.001){
      // A foreground object interrupts nearby bounce light on the actor.
      float threshold=1.03-.96*overlap;
      vec2 stepUV=.011*vec2(docSize.y/docSize.x,1.);
      float occ=0.;
      for(int i=0;i<6;i++) {
        float angle=float(i)*1.04719755;
        vec2 p=(toScene*vec3(uv+vec2(cos(angle),sin(angle))*stepUV,1.)).xy;
        occ+=smoothstep(threshold-.014,threshold+.044,textureLod(depthTex,p,0.).r);
      }
      fg*=1.-occ*.032*(1.-occluded);
    }
    a=softMatte(q,lod,a,contour.z);
  }
  a*=coverage;
  float finalAlpha=bg.a*(1.-a)+a;
  vec3 rgb=(base*bg.a*(1.-a)+fg*a)/max(minAlpha,finalAlpha);
  // Lens scatter follows bright parts of the actual background. This also
  // wraps a little of a window's light across an overlapping strand of hair.
  float hot=smoothstep(.42,.94,luma(local));
  float white=smoothstep(.53,.95,luma(straight(sceneAt(b,sceneScale-6.25))));
  vec2 dist=(uv-point)*vec2(docSize.x/docSize.y,1.);
  float radiance=exp(-dot(dist,dist)*6.4)*sceneInfo.y;
  float bloom=lens.x*(.13*hot+.092*white+.23*radiance);
  rgb+=sky*bloom*(1.-.64*sat(rgb))*(1.-.38*a)*inside(b);
  float width=min(actorSize.x*(box.z-box.x),actorSize.y*(box.w-box.y));
  vec2 lightVec=localLight*width/actorSize;
  float castLod=log2(max(1.,width)) - 3.68;
  float nearEdge=alphaAt(q-lightVec*.022,castLod)-alphaAt(q+lightVec*.048,castLod);
  float streak=alphaAt(q-lightVec*.009,castLod-2.)-alphaAt(q+lightVec*.024,castLod-2.);
  float scatter=max(0.,nearEdge*.25+streak*.16)*(1.-a)*lens.x*portrait.z*coverage*sceneInfo.y;
  scatter*=inside(q)*(1.-.75*smoothstep(.26,.80,abs(uv.y-point.y)));
  rgb+=pow(sky,vec3(1.4))*scatter*(1.-.46*sat(rgb));
  rgb+=sky*rays(uv,sceneScale)*(.94-.49*a)*(1.-.62*sat(rgb));
  if(lens.z>.001)rgb=mix(rgb,local,lens.z*.067*(.34+farDist)*(1.-a*.64));
  rgb=finishGrade(rgb,a,hot);
  outColor=mix(original,vec4(rgb*finalAlpha,finalAlpha),strength);
}`;
