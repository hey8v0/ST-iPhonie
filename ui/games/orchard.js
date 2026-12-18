import {arcade,rand,clamp,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const skins=['#62d77a','#ff8652','#ff5585','#e5ac43','#9d83eb','#7cf4ff','#ffdf52','#292c48'];
const inside=['#ff465d','#ffb437','#fff3d9','#a4dd57','#ffecbc','#bbffff','#ffe680','#ff544b'];
const blades=['#65f2ff','#ff87ba','#ffc350','#b794ff'];
const bladeNames=['冰蓝刀光','樱粉刀光','流金刀光','极光幻刃'];
function start(){return {mode:'',score:0,life:3,time:60,elapsed:0,cut:0,wave:0,next:.3,items:[],trail:[],splats:[],slow:0,rush:0,chain:0,combo:0,blade:0};}
function launch(s){
  const boss=++s.wave%7===0;
  const n=boss?1:s.rush>0?5:2+rand(3);
  for(let i=0;i<n;i++){
    const x=40+(i+.5)*260/n;
    let k=rand(5);
    if(!boss&&i===0&&s.wave%4===0)k=5+rand(2);
    if(!boss&&i===1&&s.wave>2&&s.mode!=='zen'&&!(s.rush>0)&&rand(3))k=7;
    s.items.push({x,y:495+rand(40),vx:(170-x)*.62+rand(90)-45,vy:-730-rand(125),
      k,r:boss?48:22+rand(9),angle:0,w:(rand(10)-5)*.6,hp:boss?5:1,boss,lock:0});
  }
  s.next=s.rush>0?.68:Math.max(.92,1.78-s.wave*.025);
}
function addSplat(s,x,y,c,r){
  if(!s.splats)s.splats=[];
  s.splats.push({x,y,c,r:Math.min(34,r*.92),t:2.2,seed:Math.round(x*3+y)});
  if(s.splats.length>16)s.splats.shift();
}
function cut(s,a,b,f){
  const dx=b.x-a.x,dy=b.y-a.y,d2=dx*dx+dy*dy;
  if(d2<1)return;
  for(const o of s.items.slice()){
    if(o.half||o.dead||o.lock>0)continue;
    const u=clamp(((o.x-a.x)*dx+(o.y-a.y)*dy)/d2,0,1);
    if(Math.hypot(o.x-a.x-u*dx,o.y-a.y-u*dy)>o.r)continue;
    if(--o.hp>0){
      o.lock=.09;o.vy=-160;f.shake(4,.14);f.ring(o.x,o.y,gold,54,.28);
      f.burst(o.x,o.y,gold,'再切 '+o.hp+' 刀',10);f.sound('punch');continue;
    }
    o.dead=true;
    if(o.k===7){
      f.sound('bomb');s.chain=0;f.flash(rose,.35,.28);f.shake(10,.38);f.ring(o.x,o.y,rose,105,.46);
      f.banner('切中炸弹!',rose,.85,126);
      if(s.mode==='life')s.life--;else s.time=Math.max(0,s.time-5);
      f.burst(o.x,o.y,rose,s.mode==='life'?'失去一颗心':'−5 秒',24,'spark');continue;
    }
    s.cut++;s.chain++;s.combo=.45;
    if(o.k===5){s.slow=4.5;f.flash(blue,.22,.24);f.banner('冰霜慢放!',blue,.85,118);}
    if(o.k===6){s.rush=4.5;f.flash(gold,.22,.24);f.banner('双倍狂欢果雨!',gold,.85,118);}
    const pts=(o.boss?50:2+Math.min(12,s.chain))*(s.rush>0?2:1);s.score+=pts;
    addSplat(s,o.x,o.y,inside[o.k],o.r);
    if(o.boss){f.flash(gold,.3,.26);f.shake(8,.3);f.ring(o.x,o.y,gold,95,.44);f.banner('切开巨果 +' + pts + '!',gold,.95,124);}
    else if(s.chain>=3){f.shake(3.2,.14);f.ring(o.x,o.y,inside[o.k],62,.32);f.banner(s.chain+' 连切 ×'+(s.rush>0?2:1)+'!',gold,.7,114);}
    f.sound(o.k>=5?'rainbow':'juice',{combo:s.chain});
    f.burst(o.x,o.y,inside[o.k],o.boss?'果王 +'+pts:o.k===5?'冰霜慢放':o.k===6?'双倍果雨':s.chain>=2?s.chain+' 连切 +'+pts:'+'+pts,15,s.chain>=3||o.boss?'star':'mix');
    for(const side of [-1,1])s.items.push({...o,half:side,dead:false,angle:Math.atan2(dy,dx),vx:o.vx-dy/Math.sqrt(d2)*side*120,vy:-130+dx/Math.sqrt(d2)*side*100,w:side*3});
  }
}
function fruit(p,k,r,half){
  const {g,dot,line,poly}=p;
  if(half){g.beginPath();g.rect(-r,-Math.max(0,-half)*r,r*2,r);g.clip();}
  dot(0,0,r,skins[k]);
  if(k===7){
    line(0,-r,9,-r-10,gold,3);dot(10,-r-11,5.5,rose);dot(10,-r-11,2.6,gold);
    dot(0,0,r*.69,'#121626');line(-8,-8,8,8,rose,5);line(8,-8,-8,8,rose,5);
  }else if(half||k===1||k===3){
    dot(0,0,r*.88,cream);dot(0,0,r*.8,inside[k]);
    for(let i=0;i<10;i++)p.at(0,0,i*.628,()=>k===1?line(0,0,r*.77,0,cream,1.5):dot(r*.5,0,2,ink,1));
  }else{
    if(!k)for(let i=-1;i<2;i++)dot(i*r*.53,0,r*.09,'#238566',r*.84);
    if(k===5||k===6)for(let i=0;i<6;i++)p.at(0,0,i*1.047,()=>poly([0,0,-4,-8,0,-18,4,-8],cream));
    else poly([0,-r+4,6,-r-9,19,-r-9,13,-r],mint);
  }
  if(!half){dot(-r*.38,-r*.44,r*.18,'#ffffff98',r*.11);dot(r*.35,r*.56,r*.28,'#0000001e',r*.11);}
}
export default arcade({id:'orchard',name:'果雨飞刃',art:'🍊',accent:'#fa6c52',light:'#ffedc2',note:'四款刀光 · 果汁飞溅连切',live:true,continuous:true,
  how:'滑动挥刀连切。冰蓝晶减速、金星开启双倍果雨、巨果可连划五刀。四种刀光任选，避开黑弹，挑战模式漏果也会掉心。'},{
  start,moving:s=>!!s.mode,
  act(s,key,f){
    if(key.startsWith('blade')){s.blade=+key.at(-1);f.sound('juice');return;}
    s.mode=key;f.sound('launch');},
  cancel(s){s.trail=[];},
  drag(s,type,pos,down,f){
    if(!s.mode)return;
    if(type==='down')s.trail=[];
    const last=s.trail.at(-1);
    if(last&&type!=='cancel')cut(s,last,pos,f);
    s.trail.push({...pos,t:.16});if(s.trail.length>22)s.trail.shift();
  },
  step(s,dt,f){
    s.time-=dt;s.slow-=dt;s.rush-=dt;s.elapsed+=dt;
    if((s.combo-=dt)<0)s.chain=0;
    s.trail=s.trail.filter(q=>(q.t-=dt)>0);
    if(s.splats)s.splats=s.splats.filter(q=>(q.t-=dt)>0);
    const d=s.slow>0?dt*.48:dt;
    if((s.next-=d)<=0)launch(s);
    for(const o of s.items){
      o.lock-=dt;o.angle+=o.w*d;o.x+=o.vx*d;o.y+=o.vy*d;o.vy+=870*d;
      if(!o.half&&o.x<o.r)o.vx=Math.abs(o.vx);
      if(!o.half&&o.x>340-o.r)o.vx=-Math.abs(o.vx);
      if(o.y>525&&o.vy>0){
        if(!o.dead&&!o.half&&o.k<5&&s.mode==='life'){s.life--;f.shake(5,.2);f.sound('flee');}
        o.dead=true;
      }
    }
    s.items=s.items.filter(o=>!o.dead);
    if(s.life<=0||s.mode!=='life'&&s.time<=0)f.end(s.life>0,'切开了 '+s.cut+' 颗水果');
  },
  draw(s,p,t){
    const {sky,box,dot,line,txt,at,btn,poly,hit,glow}=p;
    sky(s.slow>0?'#15618c':s.rush>0?'#59254f':'#3b2461',s.rush>0?'#e66c3e':'#dc5664',t);
    glow(252,85,80,s.slow>0?blue:gold,.34);
    dot(252,85,48,'#ffdfad42');dot(252,85,39,'#ffe8b8');
    for(let i=0;i<8;i++)poly([i*65-130,460,i*65-48,220+i%3*55,i*65+40,460],'#231d4b5c');
    // Persistent fading juice splatters on backdrop!
    for(const sp of s.splats||[]){
      p.g.save();p.g.globalAlpha=Math.min(.42,sp.t*.26);
      dot(sp.x,sp.y,sp.r,sp.c);
      for(let i=0;i<5;i++){
        const ang=i*1.25+(sp.seed%7)*.3,distR=sp.r*(.85+(i%3)*.32);
        dot(sp.x+Math.cos(ang)*distR,sp.y+Math.sin(ang)*distR,3+i%4,sp.c);
      }
      p.g.restore();
    }
    // Frost snowflakes when slow-mo is active
    if(s.slow>0){
      for(let i=0;i<14;i++)dot((i*67+t*18)%340,(i*83+t*44)%460,2.5+i%2,'#e6faff88');
    }
    if(!s.mode){
      txt('果 雨 飞 刃',170,50,28,cream);
      [0,2,1,3,4].forEach((k,i)=>at(37+i*66,158-44*Math.sin(i*.76+t*.8),i*.65+Math.sin(t+i)*.12,()=>fruit(p,k,25+i%2*10)));
      const bc=blades[s.blade]||blades[0];
      line(28,186,304,96,bc,11);line(28,186,304,96,cream,3.5);
      blades.forEach((c,i)=>{
        const x=16+i*80;
        box(x,198,70,34,'#261439ba',14,s.blade===i?cream:'#ffffff24');
        line(x+14,220,x+56,210,c,8);line(x+14,220,x+56,210,cream,2);
        hit('blade'+i,x,196,70,38,bladeNames[i]);
      });
      ['三心挑战','限时狂欢 · 60 秒','悠闲果园 · 无炸弹'].forEach((a,i)=>btn(['life','time','zen'][i],a,40,248+i*60,260,colors[i],47));
      return;
    }
    box(10,10,320,38,'#211634c4',13,'#ffffff22');
    txt(s.mode==='life'?'♥ '.repeat(Math.max(0,s.life)):Math.max(0,Math.ceil(s.time))+' 秒',64,29,17,rose);
    txt(s.rush>0?'双倍果雨!':s.slow>0?'冰霜慢放':s.chain>=2?s.chain+' 连切!':'切果中',170,29,14.5,s.slow>0?blue:gold);
    txt(s.cut+' 果',280,29,14.5,cream);
    for(const o of s.items){
      at(o.x,o.y,o.angle,()=>fruit(p,o.k,o.r,o.half));
      if(o.boss&&!o.half)p.bar(o.x-35,o.y-60,70,o.hp/5,gold,6);
    }
    const bc=blades[s.blade]||blades[0];
    s.trail.forEach((q,i)=>{
      if(i){
        const a=s.trail[i-1],col=s.blade===3?colors[i%6]:bc;
        line(a.x,a.y,q.x,q.y,col+'b8',q.t*95);
        line(a.x,a.y,q.x,q.y,cream,q.t*42);
        if(i%3===0&&q.t>.07)p.star(q.x+((i*7)%9-4),q.y+((i*11)%9-4),q.t*38,col);
      }
    });
  }
});
