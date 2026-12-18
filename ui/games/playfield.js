// Logical coordinates stay fixed when the phone is scaled or rotated.
import {canvas, loop, rand, shuffle, thinkDelay} from './kit.js';
export {rand, shuffle};
export const ink='#17243e', cream='#fff7df', gold='#ffce62', mint='#73eed2', rose='#ff8194', blue='#89c8ff', lilac='#c6a4ff';
export const colors=[mint,rose,gold,blue,lilac,'#ffab70'];
export const range=n=>Array.from({length:n},(_,i)=>i);
export const pick=a=>a[rand(a.length)];
export const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
export const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export const wait=s=>{s.wait=thinkDelay({fast:true})/1000;};

function painter(g,hits,getPressed) {
  function box(x,y,w,h,c,r=10,stroke) {
    g.beginPath();g.roundRect(x,y,w,h,r);
    if(c){g.fillStyle=c;g.fill();}
    if(stroke){g.lineWidth=1.5;g.strokeStyle=stroke;g.stroke();}
  }
  function dot(x,y,r,c,ry=r) {
    g.beginPath();g.ellipse(x,y,Math.max(.5,r),Math.max(.5,ry),0,0,Math.PI*2);g.fillStyle=c;g.fill();
  }
  function star(x,y,r,c=gold) {
    const ir=r*.36;
    g.beginPath();
    for(let i=0;i<8;i++){
      const rad=i%2?ir:r,a=i*Math.PI/4-Math.PI/2;
      const px=x+Math.cos(a)*rad,py=y+Math.sin(a)*rad;
      i?g.lineTo(px,py):g.moveTo(px,py);
    }
    g.closePath();g.fillStyle=c;g.fill();
  }
  function ring(x,y,r,c,w=2,alpha=1) {
    g.save();if(alpha<1)g.globalAlpha*=alpha;
    g.beginPath();g.arc(x,y,Math.max(1,r),0,Math.PI*2);
    g.strokeStyle=c;g.lineWidth=w;g.stroke();g.restore();
  }
  function glow(x,y,r,c,alpha=.55) {
    g.save();g.globalAlpha*=alpha;
    const rg=g.createRadialGradient?.(x,y,0,x,y,Math.max(1,r));
    if(rg?.addColorStop){
      rg.addColorStop(0,c);rg.addColorStop(1,'transparent');
      g.fillStyle=rg;g.beginPath();g.arc(x,y,Math.max(1,r),0,Math.PI*2);g.fill();
    }else{
      dot(x,y,r*.55,c);
    }
    g.restore();
  }
  function line(x,y,u,v,c,w=2) {
    g.beginPath();g.moveTo(x,y);g.lineTo(u,v);g.strokeStyle=c;g.lineWidth=w;g.stroke();
  }
  function bolt(x,y,u,v,c=gold,w=3.2) {
    const mx=(x+u)/2,my=(y+v)/2,dx=u-x,dy=v-y,len=Math.hypot(dx,dy)||1;
    const nx=-dy/len*9,ny=dx/len*9;
    g.save();
    g.beginPath();g.moveTo(x,y);
    g.lineTo(x+dx*.33+nx,y+dy*.33+ny);
    g.lineTo(mx-nx*.8,my-ny*.8);
    g.lineTo(x+dx*.72+nx*.6,y+dy*.72+ny*.6);
    g.lineTo(u,v);
    g.strokeStyle=c;g.lineWidth=w*1.6;g.globalAlpha*=.45;g.stroke();
    g.strokeStyle=c;g.lineWidth=w;g.globalAlpha=1;g.stroke();
    g.strokeStyle='#ffffff';g.lineWidth=Math.max(1,w*.42);g.stroke();
    g.restore();
  }
  function poly(coords,c,stroke) {
    g.beginPath();for(let i=0;i<coords.length;i+=2)g.lineTo(coords[i],coords[i+1]);
    g.closePath();
    if(c){g.fillStyle=c;g.fill();}
    if(stroke){g.lineWidth=1.5;g.strokeStyle=stroke;g.stroke();}
  }
  function txt(str,x,y,size=14,c=cream,max=322,align='center') {
    g.font='700 '+size+'px system-ui,sans-serif';g.textAlign=align;g.textBaseline='middle';
    g.fillStyle=c;g.fillText(String(str),x,y,max);
  }
  function at(x,y,angle,fn,k=1) {
    g.save();g.translate(x,y);g.rotate(angle);g.scale(k,k);fn();g.restore();
  }
  function grad(y,h,a,b) {
    const fill=g.createLinearGradient(0,y,0,y+h);
    fill.addColorStop(0,a);fill.addColorStop(1,b);return fill;
  }
  function felt(x,y,w,h,r=24,a='#146b5f',b='#0d3f40',trim='#e8e0ac48') {
    box(x,y+3,w,h,'#0410164a',r);
    box(x,y,w,h,grad(y,h,a,b),r,trim);
    box(x+5,y+5,w-10,h-10,null,Math.max(4,r-5),'#ffffff14');
    glow(x+w/2,y+h*.34,Math.max(w,h)*.55,'#ffffff',.075);
  }
  function sky(a='#334069',b='#141d37',t=0){
    box(0,0,340,460,grad(0,460,a,b),0);
    glow(170,62,195,'#ffffff',.11);
    glow(56,145+Math.sin(t*.7)*8,92,'#a8d8ff',.06);
    glow(292,395,148,'#000000',.18);
    for(let i=1;i<46;i++){
      const sx=(i*157)%340,sy=(i*i*43)%460,base=i%3*.58+.42;
      const tw=t?(.62+.38*Math.sin(t*2.1+i*1.3)):1;
      g.save();g.globalAlpha=.2*tw;
      if(i%11===0&&tw>.72)star(sx,sy,base*2.8,'#ffffff');
      else dot(sx,sy,base,'#ffffff');
      g.restore();
    }
  }
  function hit(key,x,y,w,h,label=key){hits.push({key,x,y,w,h,label});}
  function btn(key,label,x,y,w,c=mint,h=40,active=false,accessibleLabel=label) {
    const dark=c===ink||c==='#1b2747'||c==='#243154';
    const down=getPressed?.()===key;
    const dy=down?2.4:0;
    if(active)glow(x+w/2,y+h/2,Math.max(w,h)*.65,c,.4);
    box(x,y+3.8,w,h,'#050a1a78',12);
    box(x,y+dy,w,h,c,12,down||active?cream:dark?'#ffffff4c':'#0c163022');
    box(x+1,y+1+dy,w-2,h*.48,grad(y+1+dy,h*.48,'#ffffff42','#ffffff00'),11);
    line(x+11,y+2+dy,x+w-11,y+2+dy,'#ffffff66',1.4);
    txt(label,x+w/2,y+h/2+.5+dy,14,dark?cream:ink,w-9);
    hit(key,x,y,w,h,accessibleLabel);
  }
  function bar(x,y,w,p,c=mint,h=6) {
    box(x,y,w,h,'#0a1330c2',h/2,'#ffffff24');
    const pw=w*clamp(p,0,1);
    if(pw>1){
      box(x,y,Math.max(h,pw),h,c,h/2);
      if(h>=5)line(x+h/2,y+1.4,x+Math.max(h,pw)-h/2,y+1.4,'#ffffff5e',1.2);
    }
  }
  // Expressive animal portraits with ear highlights, eye catchlights, active halo and moods.
  function face(x,y,i,r=22,mood='normal',active=false) {
    const c=colors[Math.abs(i)%6];
    at(x,y,0,()=>{
      if(active){
        glow(0,0,29,gold,.48);
        ring(0,1,23.5,gold,2.3,.92);
      }
      dot(0,4.5,21,'#0b18385c',19);
      for(const a of [-1,1]){
        if(i%3===1){
          dot(a*10,-14,7,c,13);dot(a*10,-14,3.8,'#ffd8dc99',8.5);
        }else if(i%3===2){
          dot(a*13,-12,8,c);dot(a*13,-12,4.4,'#ffd8dc99');
        }else{
          poly([a*19,-4,a*18,-22,a*3,-13],c);poly([a*16,-6,a*15.5,-17.5,a*6.5,-12.5],'#ffd8dc99');
        }
      }
      dot(0,0,20,c,17.2);
      dot(0,4.2,16.2,cream,12.2);
      if(mood==='happy'){
        for(const a of [-1,1]){
          g.beginPath();g.arc(a*7,2,3.4,Math.PI*1.1,Math.PI*1.9);
          g.strokeStyle=ink;g.lineWidth=2.1;g.stroke();
          dot(a*11.5,6.2,3.3,'#ff7f96a6',2);
        }
        g.beginPath();g.arc(0,6.5,3,0.15*Math.PI,0.85*Math.PI);
        g.strokeStyle=ink;g.lineWidth=1.8;g.stroke();
      }else if(mood==='shock'){
        for(const a of [-1,1]){
          dot(a*7,1,3.2,'#ffffff');dot(a*7,1,2.1,ink);dot(a*7-.6,0.2,.8,'#ffffff');
          dot(a*11.5,6.5,2.6,'#89c8ff88',1.7);
        }
        dot(0,7.5,2.7,ink,3.1);
      }else if(mood==='out'){
        for(const a of [-1,1]){
          line(a*7-2.4,-1,a*7+2.4,3.2,ink,1.8);
          line(a*7+2.4,-1,a*7-2.4,3.2,ink,1.8);
        }
        line(-3,7.5,3,7.5,ink,1.6);
      }else{
        for(const a of [-1,1]){
          const gx=mood==='think'?1.3:0;
          dot(a*7+gx,1,2.4,ink,3.4);
          dot(a*7+gx-.7,-.2,.95,'#ffffff');
          dot(a*11.2,6.2,3.1,'#ef82928c',1.9);
        }
        dot(0,5.2,2.1,ink,1.6);
      }
      box(-11.5,13,23,5.2,colors[(Math.abs(i)+1)%6],3);
      dot(5,15.6,2.2,'#ffffff4c');
    },r/20);
  }
  return {resetHits:()=>{hits.length=0;},g,box,dot,star,ring,glow,line,bolt,poly,txt,at,grad,felt,sky,hit,btn,bar,face};
}

export function arcade(meta,rules) {
  return {...meta,icon:'arc'+meta.id,accentLight:meta.light||'#ffe9b8',begin:rules.start,
    make({win,doc,host,saved,api}) {
      const wrap=doc.createElement('div');
      wrap.className='arc-field';
      const {canvas:screen,g}=canvas(doc,340,460,{alpha:false});
      screen.setAttribute('aria-label',meta.name+'。'+meta.how);
      wrap.append(screen);host.replaceChildren(wrap);
      let activeKey=null;
      const hits=[],p=painter(g,hits,()=>activeKey),fx=[],controls=new Map();
      let reduced=api.lightMotion?.() ?? win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      const trimFx=()=>{ if(fx.length>96)fx.splice(0,fx.length-96); };
      let s=saved?.version===1?structuredClone(saved):rules.start(win);
      let paused=!!(saved&&meta.live),ended=false,disposed=false,pointer=null,down=null,dirty=true;
      let score=-1,clock=0,press=null,anim=null,shakeFx=null,bannerFx=null,flashFx=null;
      const play={
        get reduced(){return reduced;},
        sound:(name,o)=>api.sound?.(name,o),
        motion(name,duration=.35){if(!reduced)anim={name,duration,time:duration};},
        shake(amp=5,dur=.24){if(!reduced)shakeFx={amp,dur,t:dur};},
        flash(color=gold,alpha=.28,dur=.24){if(!reduced)flashFx={color,alpha,dur,t:dur};},
        banner(text,color=gold,dur=.95,y=152){
          bannerFx={text:String(text),color,dur:reduced?Math.min(.5,dur):dur,t:reduced?Math.min(.5,dur):dur,y};
        },
        ring(x,y,c=cream,maxR=44,dur=.36){
          if(reduced)return;
          fx.push({kind:'ring',x,y,c,maxR,dur,t:dur,dx:0,dy:0});trimFx();
        },
        burst(x,y,c,label='',n=10,style='mix'){
          n=Math.min(n,32);
          if(!reduced)for(let i=0;i<n;i++){
            const a=i*(Math.PI*2/Math.max(1,n))+((i*17)%7)*.09,v=52+((i*53+Math.round(x+y))%104);
            const shape=style==='star'||(style==='mix'&&i%3===0)?'star':style==='spark'||(style==='mix'&&i%3===1)?'spark':'dot';
            fx.push({kind:shape,x,y,c:i%4===0&&n>=12?cream:c,dx:Math.sin(a)*v,dy:Math.cos(a)*v-58,t:.52,size:3.4+(i%3)});
          }
          if(label){
            const width=Math.min(156,Array.from(label).length*13.5+22);
            const left=clamp(x,width/2+4,336-width/2);
            for(const q of fx)if(q.label&&Math.abs(q.x-left)<(q.width+width)/2&&Math.abs(q.y-(y-16))<26)q.t=0;
            fx.push({x:left,y:clamp(y-16,56,412),width,c,label,t:.8,dur:.8,dy:reduced?0:-36,dx:0});
          }
          trimFx();
        },
        end(win,text,points=s.score||0){
          if(ended||s.result)return;
          s.score=points;s.result={win,text:rules.finish?.(s,text,doc.defaultView) ?? text,score:points};s.wait=0;
          s.finish=reduced ? .35 : 1.25;
        },
      };
      function interact(key) {
        if(paused||ended||s.finish||disposed||s.wait>0)return;
        rules.act?.(s,key,play);dirty=true;paint();api.save?.();wake();
      }
      function controlsForHits(){
        const seen=new Set();
        for(const {key,x,y,w,h,label} of hits){
          seen.add(key);
          let el=controls.get(key);
          if(!el){
            el=doc.createElement('button');el.type='button';el.dataset.arc=key;
            el.onclick=()=>interact(key);wrap.append(el);controls.set(key,el);
          }
          if(el.getAttribute('aria-label')===String(label)&&el.rect===x+','+y+','+w+','+h)continue;
          el.rect=x+','+y+','+w+','+h;el.setAttribute('aria-label',label);
          el.style.cssText='left:'+x/3.4+'%;top:'+y/4.6+'%;width:'+w/3.4+'%;height:'+h/4.6+'%';
        }
        for(const [key,el] of controls)if(!seen.has(key)){el.remove();controls.delete(key);}
      }
      function paint(){
        if(score!==s.score){score=s.score||0;api.score(score);}
        if(!g)return;
        hits.length=0;g.save();g.lineCap='round';g.lineJoin='round';
        if(shakeFx){
          const k=shakeFx.t/shakeFx.dur,mag=shakeFx.amp*k;
          g.translate((Math.sin(clock*82)*mag),(Math.cos(clock*67)*mag*.85));
        }
        p.reduced=reduced;
        p.motion=name=>anim?.name===name?anim.time/anim.duration:0;
        rules.draw(s,p,reduced?0:clock);
        if(flashFx){
          g.save();g.globalAlpha=flashFx.alpha*(flashFx.t/flashFx.dur);
          p.box(0,0,340,460,flashFx.color,0);
          g.restore();
        }
        if(press){
          const {x,y,t}=press,prog=1-t/.22;
          p.ring(x,y,8+prog*26,cream,2.2,(1-prog)*.65);
          g.globalAlpha=(1-prog)*.22;
          p.dot(x,y,6+prog*14,cream);
          g.globalAlpha=1;
        }
        for(const f of fx){
          if(f.kind==='ring'){
            const prog=1-f.t/f.dur;
            p.ring(f.x,f.y,8+prog*f.maxR,f.c,2.6*(1-prog*.6),(1-prog)*.88);
          }else if(f.label){
            const a=Math.min(1,f.t*4),pop=f.dur&&f.t>f.dur-.12?1+(.12-(f.dur-f.t))*1.5:1;
            p.at(f.x,f.y,0,()=>{
              g.globalAlpha=a;
              p.box(-f.width/2,-13,f.width,26,'#091026eb',13,f.c);
              p.txt(f.label,0,.5,13.5,f.c,f.width-10);
            },pop);
          }else if(f.kind==='star'){
            g.globalAlpha=Math.min(1,f.t*3);
            p.star(f.x,f.y,(f.size||5)*1.45*Math.min(1,f.t*2.4),f.c);
          }else if(f.kind==='spark'){
            g.globalAlpha=Math.min(1,f.t*3);
            p.line(f.x,f.y,f.x-f.dx*.04,f.y-f.dy*.04,f.c,2.3);
          }else{
            g.globalAlpha=Math.min(1,f.t*3.2);
            p.dot(f.x,f.y,(f.size||5)*Math.min(1,f.t*2.4),f.c);
          }
        }
        g.globalAlpha=1;
        if(bannerFx){
          const prog=1-bannerFx.t/bannerFx.dur;
          const alpha=prog<.14?prog/.14:bannerFx.t<.22?bannerFx.t/.22:1;
          const sc=prog<.16?.82+prog/.16*.22:1;
          p.at(170,bannerFx.y,0,()=>{
            g.globalAlpha=clamp(alpha,0,1);
            p.glow(0,0,126,bannerFx.color,.32);
            p.box(-138,-22,276,44,'#091028ee',22,bannerFx.color);
            p.line(-98,-19,98,-19,'#ffffff4c',1.3);
            p.txt(bannerFx.text,0,1,16.5,bannerFx.color,256);
          },sc);
        }
        g.restore();
        if(dirty){controlsForHits();dirty=false;}
      }
      function busy(){return !paused&&!disposed&&!ended&&(s.finish||s.wait||anim||press||shakeFx||bannerFx||flashFx||fx.length||rules.moving?.(s));}
      function wake(){if(busy())timer.start();else timer.stop();}
      const timer=loop(win,ms=>{
        const dt=Math.min(.065,ms/1000);clock+=dt;
        if(press&&(press.t-=dt)<=0)press=null;
        if(anim&&(anim.time-=dt)<=0)anim=null;
        if(shakeFx&&(shakeFx.t-=dt)<=0)shakeFx=null;
        if(bannerFx&&(bannerFx.t-=dt)<=0)bannerFx=null;
        if(flashFx&&(flashFx.t-=dt)<=0)flashFx=null;
        if(s.finish){
          s.finish-=dt;
          if(s.finish<=0){ended=true;timer.stop();api.over(s.result);return;}
        }else if(s.wait>0){
          s.wait-=dt;
          if(s.wait<=0){s.wait=0;rules.act(s,'cpu',play);dirty=true;api.save?.();}
        }else if(rules.moving?.(s)){
          if(rules.step(s,dt,play)){dirty=true;api.save?.();}
        }
        for(let i=fx.length-1;i>=0;i--){
          const f=fx[i];f.t-=dt;f.x+=dt*f.dx;f.y+=dt*f.dy;
          if(!f.label&&f.kind!=='ring')f.dy+=dt*320;
          if(f.t<=0)fx.splice(i,1);
        }
        paint();wake();
      });
      function point(e){
        const b=screen.getBoundingClientRect();
        return {x:(e.clientX-b.left)*340/b.width,y:(e.clientY-b.top)*460/b.height};
      }
      function gesture(type,e){
        if(paused||ended||disposed||s.finish)return;
        const pos=point(e);
        if(type==='down'){
          if(pointer!==null||e.button>0)return;
          pointer=e.pointerId;down=pos;
          down.key=hits.findLast(q=>pos.x>=q.x&&pos.y>=q.y&&pos.x<q.x+q.w&&pos.y<q.y+q.h)?.key;
          activeKey=down.key??null;
          if(!reduced&&down.key!=null)press={...pos,t:.22};
          screen.setPointerCapture?.(pointer);
        }else if(pointer!==e.pointerId)return;
        if(rules.drag)rules.drag(s,type,pos,down,play);
        if(type==='up'&&dist(pos,down)<12){
          const h=hits.findLast(q=>pos.x>=q.x&&pos.y>=q.y&&pos.x<q.x+q.w&&pos.y<q.y+q.h);
          if(h&&h.key===down.key)interact(h.key);
        }
        if(type==='up'||type==='cancel'){pointer=null;activeKey=null;dirty=true;api.save?.();}
        if(type!=='move'||rules.drag&&!timer.running)paint();
        wake();
      }
      for(const type of ['down','move','up','cancel'])screen.addEventListener('pointer'+type,e=>gesture(type,e));
      function resetInput(){pointer=null;activeKey=null;rules.cancel?.(s);}
      function snapshot(){
        if(ended||s.result)return null;
        const out=structuredClone(s);rules.cancel?.(out);return {...out,version:1};
      }
      paint();wake();
      return {state:snapshot,
        setReduced(value){
          reduced=value;
          if(value){press=anim=shakeFx=flashFx=null;fx.length=0;}
          paint();
        },
        pause(){if(ended||paused)return false;paused=true;resetInput();timer.stop();return true;},
        resume(){paused=false;paint();wake();},
        restart(){s=rules.start(win);resetInput();fx.length=0;press=anim=shakeFx=bannerFx=flashFx=null;ended=paused=false;dirty=true;paint();wake();},
        dispose(){disposed=true;timer.stop();wrap.remove();controls.clear();},
      };
    }};
}
