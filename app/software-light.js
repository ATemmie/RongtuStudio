/* Portable rendering for sessions with hardware acceleration disabled.
   This path uses the same scene analysis, matte, light position and transforms. */
(() => {
  'use strict';
  const K=window.SceneKit,clamp=K.clamp;
  function draw(ctx,doc,w,h,L,before) {
    const work=K.canvas(w,h,true),actor=K.canvas(w,h,true);
    const back=K.transform(doc.base,doc.baseTransform,w,h,false);
    const top=K.transform(doc.top,doc.topTransform,w,h);
    const {light:a}=L,b=L.actor.box,s=doc.studio,p=doc.portrait;
    const m=before?0:s.strength;
    if(m&&s.blur>.06)work.filter='blur('+s.blur*s.blur*m*Math.min(w,h)*.012+'px)';
    back.draw(work);work.filter='none';
    const rx=Math.max(1,Math.min(top.w*b.ww,top.h*b.hh)*.21);
    if(m&&!b.cropped&&s.ground>.01){
      for(const foot of a.feet){
        const x=foot.x*w,y=foot.y*h,r=Math.max(4,w*foot.size);
        work.save();work.translate(x,y);work.scale(r,r*.21);
        const gr=work.createRadialGradient(0,0,0,0,0,1);
        gr.addColorStop(0,'rgba(9,7,13,'+s.ground*m*doc.opacity+')');gr.addColorStop(1,'rgba(9,7,13,0)');
        work.fillStyle=gr;work.fillRect(-1,-1,2,2);work.restore();
      }
    }
    top.draw(actor,L.actor.image);
    if(m){
      const fg=actor.getImageData(0,0,w,h),d=fg.data;
      let tone;
      if(L.tone){
        const ink=K.canvas(w,h,true);top.draw(ink,L.tone);tone=ink.getImageData(0,0,w,h).data;
      }
      const channels=a.ambient,light=a.key,average=(channels[0]+channels[1]+channels[2])/3;
      const shift=Math.max(.6,rx*.047),soft=shift*4.4;
      const face=a.faceDoc,lum=clamp((a.value+.29)/(b.value+.35),.52,1.32);
      const gain=Math.pow(2,s.exposure);
      const alpha=(x,y)=>d[(clamp(Math.round(y),0,h-1)*w+clamp(Math.round(x),0,w-1))*4+3]/255;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=4*(y*w+x);if(!d[i+3])continue;
        const nx=(x/w-a.center.x)/a.width,ny=(y/h-a.center.y)/a.height;
        const facing=clamp(.44+nx*a.dx+ny*a.dy);
        const near=1-alpha(x+shift*a.dx,y+shift*a.dy);
        const broad=1-alpha(x+soft*a.dx,y+soft*a.dy);
        const f=Math.exp(-(((x-face.x*w)/rx)**2+((y-face.y*h)/(rx*1.3))**2));
        const key=(near*.68+broad*.30)*p.rim*(.35+.7*a.backlit)*facing;
        const ev=gain*(1+(lum-1)*.7*p.ambient)*(1-p.shadow*(.24+.51*a.backlit)*(1-facing*.82)+f*(s.face-.35)*.4);
        for(let c=0;c<3;c++) {
          const pig=d[i+c]/255,cast=1+((channels[c]-average)*.74+(light[c]-1)*facing*.35)*p.ambient;
          let v=pig*ev*cast+channels[c]*p.ambient*.048+key*light[c]*(1-pig*.48);
          if(tone){
            const delta=(tone[i]-128)/127;
            v=v*Math.pow(2,delta*1.39)+Math.max(0,delta)*light[c]*.12;
          }
          d[i+c]=255*(pig+(v-pig)*m);
        }
      }
      actor.putImageData(fg,0,0);
    }
    if(m&&((doc.baseDepth&&s.overlap>.001)||L.front)){
      const mask=K.canvas(w,h,true);
      if(doc.baseDepth&&s.overlap>.001)back.draw(mask,doc.baseDepth.canvas);
      const img=mask.getImageData(0,0,w,h);
      for(let i=3;i<img.data.length;i+=4)img.data[i]*=clamp((img.data[i-3]/255-1+.96*s.overlap)/.06);
      if(L.front){
        mask.clearRect(0,0,w,h);back.draw(mask,L.front);
        const d=mask.getImageData(0,0,w,h).data;
        for(let i=3;i<img.data.length;i+=4)if(d[i]){
          const p=clamp((d[i-3]-128)/127,-1,1);
          img.data[i]+=(p>=0?255-img.data[i]:img.data[i])*p;
        }
      }
      mask.putImageData(img,0,0);
      actor.globalCompositeOperation='destination-out';actor.drawImage(mask.canvas,0,0);
    }
    work.globalAlpha=doc.opacity;work.drawImage(actor.canvas,0,0);
    if(m&&s.bloom>.01){
      work.globalCompositeOperation='screen';work.globalAlpha=s.bloom*m*.35;
      const glow=work.createRadialGradient(a.point.x*w,a.point.y*h,0,a.point.x*w,a.point.y*h,Math.min(w,h)*.65);
      glow.addColorStop(0,'rgb('+a.key.map(v=>Math.round(v*255)).join(',')+')');glow.addColorStop(1,'transparent');
      work.fillStyle=glow;work.fillRect(0,0,w,h);
    }
    if(m){
      const img=work.getImageData(0,0,w,h),d=img.data;
      const bias=[[0,0,0],[-3,5,6],[13,20,24],[30,16,31],[-21,-12,10],[23,4,-13]][K.style(s.style).index];
      for(let i=0;i<d.length;i+=4)for(let c=0;c<3;c++)d[i+c]+=m*(s.grade*bias[c]+(1-c)*s.warmth*.14*(d[i+c]+30));
      work.putImageData(img,0,0);
    }
    ctx.drawImage(work.canvas,0,0);
  }
  window.SoftwareLight=Object.freeze({draw});
})();
