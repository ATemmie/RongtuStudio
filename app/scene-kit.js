/* Shared coordinates, physical cues and photographic looks. Positions in the editor
   are fractions of the document. Local masks stay in the original image's space. */
(() => {
  'use strict';
  const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
  const lerp=(a,b,t)=>a+(b-a)*t;
  const lum=(r,g,b)=>.2126*r+.7152*g+.0722*b;
  const profiles=new WeakMap(),liveProfiles=new WeakMap(),scenes=new WeakMap();
  const looks=[
    //                   tint, shade, rim, glow, lift, warmth, focus, air, grain, grade, shafts
    ['natural','自然入景', .82,.72,.72,.40,.02, .00,.12,.18,.16,.48,.12],
    ['cinema','电影光影', .94,.87,.87,.53,.01, .06,.20,.20,.32,.83,.38],
    ['clear','日系清透', .63,.39,.50,.36,.27,-.12,.26,.37,.10,.84,.10],
    ['haze','梦幻柔光', .71,.46,.77,.84,.18, .07,.48,.51,.12,.82,.27],
    ['dusk','暮色暗调', .93,.87,.74,.30,-.14,-.28,.18,.17,.40,.84,.09],
    ['sun','逆光金辉', .86,.78,1,.82,.02, .27,.17,.23,.16,.78,.58]
  ].map(([id,label,ambient,shadow,rim,bloom,exposure,warmth,blur,air,grain,grade,shafts],index)=>
    Object.freeze({id,label,index,portrait:{ambient,shadow,rim},look:{style:id,bloom,exposure,warmth,blur,air,grain,grade,shafts}}));
  const style=id=>looks.find(it=>it.id===id)||looks[0];
  const defaults=(id='natural')=>({...style(id).look, strength:1,face:.55,detail:.62,ground:.63,
    volume:.76, edge:.22, overlap:0, autoFront:true, point:null, focus:null});
  const preset=(s,id)=>({...s,portrait:{...s.portrait,...style(id).portrait},
    studio:{...defaults(id),point:s.studio?.point||null,focus:s.studio?.focus||null,overlap:s.studio?.overlap||0,autoFront:s.studio?.autoFront??true,edge:s.studio?.edge??.22}});
  function canvas(w,h,read=false) {
    const el=document.createElement('canvas');el.width=Math.max(1,Math.round(w));el.height=Math.max(1,Math.round(h));
    return el.getContext('2d',{willReadFrequently:read});
  }
  function sample(image,size) {
    const scale=Math.min(1,size/Math.max(image.width,image.height));
    const ctx=canvas(image.width*scale,image.height*scale,true);
    ctx.imageSmoothingQuality='high';ctx.drawImage(image,0,0,ctx.canvas.width,ctx.canvas.height);
    const {width:w,height:h}=ctx.canvas;
    return {data:ctx.getImageData(0,0,w,h).data,w,h};
  }
  function transform(image,t,width,height,contain=true) {
    const fit=(contain?Math.min:Math.max)(width/image.width,height/image.height)*t.scale;
    const w=image.width*fit,h=image.height*fit,cx=.5+(t.x||0),cy=.5+(t.y||0);
    const angle=(t.rotation||0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),m=t.flip?-1:1;
    const ax=c*m*w/width,bx=-s*h/width,ay=s*m*w/height,by=c*h/height;
    const xx=c*m*width/w,yx=s*m*height/w,xy=-s*width/h,yy=c*height/h;
    return {cx,cy,w,h,fit,c,s,m,width,height,
      forward:(x,y)=>({x:cx+ax*(x-.5)+bx*(y-.5),y:cy+ay*(x-.5)+by*(y-.5)}),
      inverse:(x,y)=>({x:.5+xx*(x-cx)+yx*(y-cy),y:.5+xy*(x-cx)+yy*(y-cy)}),
      matrix:[xx,xy,0,yx,yy,0,.5-xx*cx-yx*cy,.5-xy*cx-yy*cy,1],
      draw(ctx,source=image){ctx.save();ctx.translate(cx*width,cy*height);ctx.rotate(angle);ctx.scale(m,1);
        ctx.drawImage(source,-w/2,-h/2,w,h);ctx.restore();}
    };
  }
  // Median-filtered bounds ignore isolated semi-transparent specks left by a cutout.
  function bounds(image) {
    const {data:d,w,h}=sample(image,208);
    const rows=new Float32Array(h),cols=new Float32Array(w);
    let weight=0,value=0,ink=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
      const i=4*(y*w+x),a=d[i+3]/255;
      if(a<.16)continue;
      rows[y]+=a;cols[x]+=a;
      const v=lum(d[i],d[i+1],d[i+2]);value+=v*a;weight+=a;if(v<55)ink+=a;
    }
    function limits(v) {
      let left=0,right=v.length-1,a=weight*.00045,b=a;
      while(left<right&&(a-=v[left])>0)left++;
      while(right>left&&(b-=v[right])>0)right--;
      return [left/v.length,(right+1)/v.length];
    }
    const [l,r]=limits(cols),[t,b]=limits(rows);
    const ww=Math.max(.005,r-l),hh=Math.max(.005,b-t);
    const tail=Math.max(0,Math.round(b*h)-1);
    const flatEnd=rows[tail]/Math.max(1,rows[Math.max(0,tail-3)]);
    const cropped=(b>.982&&rows[h-1]>w*ww*.105)||(rows[tail]>w*ww*.42&&flatEnd>.72);
    const center=(l+r)/2;
    let fx=0,fy=0,sum=0;
    // Estimate a protected face region. Skin is a weak cue, never a hard mask.
    // For stylised or non-human characters it can be placed by the user.
    const expectedY=t+hh*(cropped?.235:.147);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const j=4*(y*w+x),u=(x+.5)/w,v=(y+.5)/h;
      if(d[j+3]<160||v<t+.035*hh||v>t+.44*hh)continue;
      const red=d[j],g=d[j+1],blue=d[j+2];
      const k=clamp((g-52)/100)*clamp((red-blue+8)/37)*clamp((g-blue+20)/28)*clamp((105-red+g)/67);
      const a=k*Math.exp(-(((u-center)/(.29*ww))**2+((v-expectedY)/(.139*hh))**2));
      fx+=u*a;fy+=v*a;sum+=a;
    }
    const face={x:sum>1?fx/sum:center,y:sum>1?fy/sum:expectedY};
    const foot=[];
    for(let x=0;x<w;x++) {
      let low=0;
      for(let y=h-1;y>=0;y--)if(d[4*(y*w+x)+3]>128){low=(y+1)/h;break}
      if(low>=b-.060*hh)foot.push([(x+.5)/w,low]);
    }
    const patches=[];
    for(const [x,y] of foot) {
      const p=patches[patches.length-1];
      if(!p||x-p.last>.065*ww)patches.push({first:x,last:x,bottom:y});
      else {p.last=x;p.bottom=Math.max(p.bottom,y);}
    }
    patches.sort((a,b)=>(b.last-b.first)-(a.last-a.first));
    const feet=patches.slice(0,2).map(p=>({x:(p.first+p.last)/2,y:p.bottom,size:Math.max(.045*ww,p.last-p.first)}));
    if(!feet.length)feet.push({x:center,y:b,size:.09*ww});
    return {l,r,t,b,ww,hh,face,feet,cropped,value:weight?value/weight/255:.5,dark:weight?ink/weight:0,coverage:weight/(w*h)};
  }
  function removeSpill(ctx,key) {
    if(!key)return;
    const {width:w,height:h}=ctx.canvas;
    const [kr,kg,kb]=key.color;
    // Work in strips so a 4K import needn't allocate a second 64MB frame.
    for(let y=0;y<h;y+=256) {
      const px=ctx.getImageData(0,y,w,Math.min(256,h-y)),d=px.data;
      for(let j=0;j<d.length;j+=4){
        const a=d[j+3]/255;
        if(!a)continue;
        if(a>=1){
          if(!key.green||d[j+1]<Math.max(d[j],d[j+2])+12)continue;
          const nearEdge=(j>=4&&d[j-1]<236)||(j+7<d.length&&d[j+7]<236)||
            (j>=w*4&&d[j+3-w*4]<236)||(j+3+w*4<d.length&&d[j+3+w*4]<236);
          if(!nearEdge)continue;
        }
        const k=Math.min(5.5,(1-a)/Math.max(.10,a))*.96;
        d[j]+=(d[j]-kr)*k;d[j+1]+=(d[j+1]-kg)*k;d[j+2]+=(d[j+2]-kb)*k;
        if(key.green){
          const hi=Math.max(d[j],d[j+2]);
          const extra=Math.max(0,d[j+1]-hi);
          d[j+1]-=extra*.95;d[j]+=extra*.09;d[j+2]+=extra*.08;
        }
      }
      ctx.putImageData(px,0,y);
    }
  }
  function subject(doc,drawStroke) {
    const src=doc.top,mask=doc.portraitMask||null,strokes=(doc.strokes||[]).filter(s=>s.space==='subject');
    const last=strokes.at(-1)?.points?.length||0;
    const live=!!doc.liveStroke&&strokes.length&&strokes.at(-1)===doc.strokes.at(-1);
    const cache=live?liveProfiles:profiles;
    const old=cache.get(src);
    if(old&&old.mask===mask&&old.last===last&&old.strokes.length===strokes.length&&old.strokes.every((s,i)=>s===strokes[i]))return old;
    let image=src;
    if(mask||strokes.length) {
      const ratio=live?Math.min(1,1016/Math.max(src.width,src.height)):1;
      const ctx=canvas(src.width*ratio,src.height*ratio,!!doc.matteKey);
      const {width:w,height:h}=ctx.canvas;
      ctx.imageSmoothingQuality='high';
      if(mask)ctx.drawImage(mask,0,0,w,h);
      else {ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h)}
      for(const s of strokes)drawStroke(ctx,s,w,h,live);
      ctx.globalCompositeOperation='source-in';ctx.drawImage(src,0,0,w,h);
      ctx.globalCompositeOperation='source-over';
      if(mask)removeSpill(ctx,doc.matteKey);
      image=ctx.canvas;
    }
    const result={image,mask,strokes,last,box:live&&profiles.get(src)?.box||bounds(image)};
    cache.set(src,result);return result;
  }
  function scene(doc) {
    const src=doc.base;if(!src)return null;
    const ratio=doc.width/doc.height,t=doc.baseTransform;
    const key=[ratio,t.x,t.y,t.scale,t.flip,t.rotation].join();
    const old=scenes.get(src);if(old&&old.key===key)return old;
    const ctx=canvas(Math.min(120,120*ratio),Math.min(120,120/ratio),true);
    const w=ctx.canvas.width,h=ctx.canvas.height;
    ctx.imageSmoothingQuality='high';
    transform(src,t,w,h,false).draw(ctx);
    const data=ctx.getImageData(0,0,w,h).data;
    const values=new Float32Array(w*h),hist=new Uint32Array(256);
    let count=0,total=0;
    for(let j=0;j<values.length;j++) {
      if(data[4*j+3]<30)continue;
      const v=lum(data[j*4],data[j*4+1],data[j*4+2]);
      values[j]=v/255;hist[Math.round(v)]++;total+=v;count++;
    }
    const percentile=q=>{let p=count*q;for(let i=0;i<256;i++)if((p-=hist[i])<=0)return i/255;return 1};
    const p05=percentile(.05),p98=percentile(.98),p85=percentile(.85),avg=count?total/(count*255):.5;
    const source=[0,0,0],shade=[0,0,0];
    let high=0,low=0,wx=0,wy=0,best=0,bestX=.32,bestY=.14,peak=0;
    const coarse=new Float32Array(12*10);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
      const j=y*w+x,i=4*j;
      if(data[i+3]<30)continue;
      const v=values[j],u=(x+.5)/w,f=(y+.5)/h;
      const q=clamp((v-p85*.72)/Math.max(.1,p98-p85*.72));
      const a=(q**3+.0001)*(1-.82*f)*(1-.44*f);
      const dark=(1-q)*clamp(.12+v*3);
      high+=a;low+=dark;wx+=a*u;wy+=a*f;
      const bin=Math.min(9,Math.floor(f*10))*12+Math.min(11,Math.floor(u*12));
      coarse[bin]+=a*(.44+v*v);
      for(let c=0;c<3;c++){source[c]+=data[i+c]*a;shade[c]+=data[i+c]*dark}
    }
    for(let j=0;j<coarse.length;j++){
      const score=coarse[j]*(1-.037*Math.floor(j/12));
      if(score>best){best=score;bestX=(j%12+.5)/12;bestY=(Math.floor(j/12)+.5)/10;}
    }
    for(let c=0;c<3;c++){
      source[c]=high?source[c]/(high*255):1;
      shade[c]=low?shade[c]/(low*255):.45;
    }
    peak=Math.max(.01,...source);
    // A clipped lamp often records as white. Sample the penumbra for its hue.
    const direct=source.map(v=>clamp(1-(1-v/peak)*1.52,.18,1));
    const diff=clamp((p98-p05-.2)/.66);
    const point={x:lerp(high?wx/high:.4,bestX,.39*diff),y:lerp(high?wy/high:.28,bestY,.54*diff)};
    const result={key,w,h,data,values,p05,p98,p85,avg,shade,source,direct,point,hot:{x:bestX,y:bestY},contrast:diff};
    scenes.set(src,result);return result;
  }
  function autoPlace(doc,box) {
    const {width,height,top}=doc;
    const d=scene(doc),ratio=width/height;
    const t=transform(top,{scale:1},width,height);
    const desired=box.cropped?.925:.82;
    let scale=clamp(Math.min(desired*height/(t.h*box.hh),.9*width/(t.w*box.ww)),.1,3);
    if(box.cropped&&scale*t.h*box.hh<height*.70)scale=Math.min(3,Math.max(scale,.78*height/(t.h*box.hh)));
    const w=t.w*scale/width,h=t.h*scale/height;
    const off=clamp((.97-w*box.ww)/2,0,ratio>=1.15?.205:.12);
    const side=d&&d.point.x>.52?-1:1;
    const spread=d&&Math.abs(d.point.x-.5)<.07?.42:1;
    const x=side*off*spread-(.5*(box.l+box.r)-.5)*w;
    const y=(box.cropped?1.003:.925)-.5-(box.b-.5)*h;
    return {x:clamp(x,-4,4),y:clamp(y,-4,4),scale,rotation:0,flip:false};
  }
  function lighting(doc,box,top,base) {
    const info=scene(doc),p=doc.portrait,s=doc.studio;
    const ratio=doc.width/doc.height;
    const f=s.focus||box.face,face=top.forward(f.x,f.y);
    const center=top.forward((box.l+box.r)/2,box.t+box.hh*.39);
    const origin={x:lerp(center.x,face.x,.48),y:lerp(center.y,face.y,.48)};
    const width=Math.max(.025,top.w*box.ww/doc.width);
    const height=Math.max(.025,top.h*box.hh/doc.height);
    let point=s.point||info.point;
    if(!s.point&&p.light!=='auto'){
      point=p.light==='left'?{x:0,y:.26}:p.light==='right'?{x:1,y:.26}:{x:clamp(origin.x),y:0};
    }
    let dx=(point.x-origin.x)*ratio,dy=point.y-origin.y;
    if(!s.point) {
      if(p.light==='left')dx=-Math.max(.25,Math.abs(dx));
      if(p.light==='right')dx=Math.max(.25,Math.abs(dx));
      if(p.light==='top')dx=0;
      dy=Math.min(-.09,dy-.10);
      if(info.contrast<.2&&p.light==='auto')dy-=.25;
    }
    if(Math.hypot(dx,dy)<.001)dy=-.1;
    const mag=Math.hypot(dx,dy);dx/=mag;dy/=mag;
    const env=[0,0,0], source=[0,0,0];
    let total=0,lit=0,local=0,neighbor=0,nearWeight=0;
    for(let y=0;y<info.h;y++)for(let x=0;x<info.w;x++){
      const j=y*info.w+x,i=4*j;
      if(info.data[i+3]<20)continue;
      const u=(x+.5)/info.w,v=(y+.5)/info.h;
      const dv=(v-center.y)/Math.max(.17,height*.55);
      const du=(u-center.x)/Math.max(.13,width*.63);
      const a=1/(1+(du*du+dv*dv)**2);
      const brightness=info.values[j];
      const q=a*(1-clamp((brightness-info.avg)*1.9)*.58);
      const nx=(u-point.x)*ratio,ny=v-point.y;
      const b=Math.max(.006,brightness**2)/(1+((nx*nx+ny*ny)*28)**2);
      total+=q;local+=brightness*q;lit+=b;
      neighbor+=brightness*a;nearWeight+=a;
      for(let k=0;k<3;k++){env[k]+=info.data[i+k]*q;source[k]+=info.data[i+k]*b;}
    }
    for(let k=0;k<3;k++) {
      env[k]=total?env[k]/(255*total):.42;
      source[k]=lit?source[k]/(255*lit):info.direct[k];
    }
    const peak=Math.max(.015,...source);
    const key=info.direct.map((v,k)=>lerp(v,clamp(1-(1-source[k]/peak)*1.37,.15,1),s.point?.68:.38));
    const ambient=env.map((v,k)=>lerp(v,info.shade[k],.23));
    const lightness=total?local/total:info.avg;
    const value=lerp(lightness,info.avg,.22);
    const backlit=clamp((info.p98-value-.21)*1.60)*info.contrast;
    const feet=box.feet.map(v=>({...top.forward(v.x,v.y),size:v.size*top.w/doc.width}));
    const ground=feet.reduce((a,b)=>a.y>b.y?a:b);
    const occlusion=doc.baseDepth?depthAt(doc.baseDepth,base.inverse(ground.x,ground.y)):0;
    return {dx,dy,point,hot:info.hot,face:f,faceDoc:face,width,height,center,ambient,key,value,backlit,
      avg:info.avg,white:info.p98,contrast:info.contrast,feet,ground,occlusion,neighbor:nearWeight?neighbor/nearWeight:info.avg};
  }
  function depthAt(map,p) {
    const x=Math.round(clamp(p.x)*(map.w-1)),y=Math.round(clamp(p.y)*(map.h-1));
    return map.bytes[y*map.w+x]/255;
  }
  // Choose foreground automatically only where depth has a clear discontinuity.
  // A gradual hill or a continuous floor is left alone. Check the upper body
  // and the face before allowing any near object to cover the character.
  const frontInfo=new WeakMap();
  function nearLayer(z) {
    if(frontInfo.has(z))return frontInfo.get(z);
    const {w,h,bytes}=z,n=bytes.length;
    let edges=0,near=0,far=0,upper=0;
    const hist=new Float32Array(64),step=Math.max(1,Math.round(Math.max(w,h)*.008));
    for(let i=0;i<n;i++){
      const v=bytes[i];hist[v>>2]++;
      if(v<74)far++;
      if(v>158){near++;if(i<n*.5)upper++}
      if((i+step*w<n&&Math.abs(v-bytes[i+step*w])>53)||(i%w+step<w&&Math.abs(v-bytes[i+step])>53))edges++;
    }
    let overlap=0;
    if(edges/n>.014&&near/n>.014&&near/n<.44&&upper/near<.27&&far/n<.64) {
      let best=Infinity;
      for(let i=36;i<49;i++){
        const score=hist[i-1]+2*hist[i]+hist[i+1]+n*.0008*Math.abs(i-41);
        // Include the far side of near objects such as chair backs.
        if(score<best){best=score;overlap=Math.round((1.03-(i-5)/64)*100/.96)/100}
      }
    }
    frontInfo.set(z,overlap);return overlap;
  }
  function automaticOverlap(doc) {
    const z=doc.baseDepth;
    if(!z||!doc.top||!doc.base||doc.mode!=='portrait')return 0;
    const overlap=nearLayer(z);if(!overlap)return 0;
    const actor=transform(doc.top,doc.topTransform,doc.width,doc.height);
    const bg=transform(doc.base,doc.baseTransform,doc.width,doc.height,false);
    const threshold=1.03-overlap*.96;
    const near=(x,y)=>{
      const p=actor.forward(x,y);
      if(p.x<0||p.x>1||p.y<0||p.y>1)return false;
      return depthAt(z,bg.inverse(p.x,p.y))>threshold-.015;
    };
    const focus=doc.studio.focus||{x:.5,y:.23};
    if(near(focus.x,focus.y))return 0;
    let n=0;
    for(let j=0;j<9;j++)for(let i=0;i<7;i++) {
      if(near(.13+.12*i,.06+.103*j)){
        if(j<4&&i>1&&i<5)return 0;
        n++;
      }
    }
    return n>=1&&n<=22?overlap:0;
  }
  function suggestOverlap(doc,L) {
    const z=doc.baseDepth,b=L.actor.box,values=[],upper=[];
    if(!z)return 0;
    const alpha=sample(L.actor.image,96);
    for(let j=0;j<alpha.h;j++)for(let i=0;i<alpha.w;i++){
      if(alpha.data[4*(j*alpha.w+i)+3]<144)continue;
      const v=(j+.5)/alpha.h;
      const p=L.top.forward((i+.5)/alpha.w,v);
      if(p.x<0||p.x>1||p.y<0||p.y>1)continue;
      const value=depthAt(z,L.base.inverse(p.x,p.y));
      if(v<b.t+b.hh*.54)upper.push(value);else values.push(value);
    }
    if(values.length<8)return 0;
    upper.sort((a,b)=>a-b);values.sort((a,b)=>a-b);
    const far=upper[Math.floor(upper.length*.78)]||0;
    const near=values[Math.floor(values.length*.98)];
    if(near<far+.10||near<.38)return 0;
    const threshold=clamp(Math.max(far+.08,values[Math.floor(values.length*.75)]-.035,
      b.cropped?.52:L.light.occlusion+.065),.37,.98);
    if(near<threshold+.022)return 0;
    return clamp(Math.round(100*(1.03-threshold)/.96)/100,.05,.72);
  }
  window.SceneKit=Object.freeze({automaticOverlap,suggestOverlap,canvas,sample,transform,subject,bounds,scene,lighting,defaults,looks,style,preset,autoPlace,clamp});
})();
