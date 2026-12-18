import {arcade,rand,clamp,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const skins=['#62d77a','#ff8652','#ff5585','#e5ac43','#9d83eb','#7cf4ff','#ffdf52','#292c48','#3995ff','#ff6394','#5ae6ba','#ab70ff'];
const inside=['#ff465d','#ffb437','#fff3d9','#a4dd57','#ffecbc','#bbffff','#ffe680','#ff544b','#c2ecff','#ffc2d6','#ccffe6','#e4cdff'];
const blades=['#65f2ff','#ff87ba','#ffc350','#b794ff','#83ff9c'];
const bladeNames=['冰蓝刀光','樱粉刀光','流金刀光','极光幻刃','萤火流星'];
const scenery=['暮色山谷','青竹林','落日海滩','西瓜小摊'];
const prizes=[[80,'青竹林'],[160,'落日海滩'],[260,'西瓜小摊'],[400,'萤火流星']];
const key='st-iphonie-orchard-points';
function points(win){
  try{return Math.max(0,Number(win?.localStorage.getItem(key))||0);}catch{return 0;}
}
function finish(s,text,win){
  const before=points(win), total=before+s.score;
  const stats=`${text} · 最高 ${s.bestChain||0} 连切 · 完美 ${s.perfect||0} 次`;
  try{win.localStorage.setItem(key,String(total));}catch{return stats;}
  const unlocked=prizes.filter(([n])=>before<n&&total>=n).map(([,label])=>label);
  return stats+(unlocked.length?' · 解锁'+unlocked.join('、'):'');
}
function start(win){return {points:points(win),scene:0,streak:0,fever:0,magnet:0,focus:0,mode:'',score:0,life:3,time:60,elapsed:0,cut:0,wave:0,next:.3,items:[],trail:[],splats:[],slow:0,rush:0,chain:0,combo:0,blade:0};}
function launch(s){
  const boss=++s.wave%7===0;
  const n=boss?1:s.fever>0?6:s.rush>0?5:2+rand(3);
  for(let i=0;i<n;i++){
    const x=40+(i+.5)*260/n;
    let k=rand(5);
    if(!boss&&i===0&&s.wave%4===0)k=[5,6,8,9,10,11][rand(6)];
    if(!boss&&i===1&&s.wave>2&&s.mode!=='zen'&&!(s.rush>0||s.fever>0)&&rand(3))k=7;
    s.items.push({x,y:495+rand(40),vx:(170-x)*.62+rand(90)-45,vy:-730-rand(125),
      k,r:boss?48:22+rand(9),angle:0,w:(rand(10)-5)*.6,hp:boss?5:1,boss,lock:0});
  }
  s.next=s.fever>0?.54:s.rush>0?.68:Math.max(.92,1.78-s.wave*.025);
}
function addSplat(s,x,y,c,r){
  if(!s.splats)s.splats=[];
  s.splats.push({x,y,c,r:Math.min(34,r*.92),t:2.2,seed:Math.round(x*3+y)});
  if(s.splats.length>16)s.splats.shift();
}
function cut(s,a,b,f,linked=null){
  const dx=b.x-a.x,dy=b.y-a.y,d2=dx*dx+dy*dy;
  if(d2<1)return;
  if(d2>225&&!linked)f.sound('blade',{pan:b.x/170-1,force:Math.min(1,Math.sqrt(d2)/60)});
  for(const o of s.items.slice()){
    if(o.half||o.dead||o.lock>0||(linked&&o!==linked))continue;
    const u=clamp(((o.x-a.x)*dx+(o.y-a.y)*dy)/d2,0,1);
    const miss=Math.hypot(o.x-a.x-u*dx,o.y-a.y-u*dy);
    if(miss>o.r)continue;
    if(--o.hp>0){
      o.lock=.09;o.vy=-160;f.shake(4,.14);f.ring(o.x,o.y,gold,54,.28);
      f.burst(o.x,o.y,gold,'再切 '+o.hp+' 刀',10);f.sound('punch');continue;
    }
    o.dead=true;
    if(o.k===7){
      f.sound('bomb');s.chain=s.streak=0;f.flash(rose,.35,.28);f.shake(10,.38);f.ring(o.x,o.y,rose,105,.46);
      f.banner('切中炸弹!',rose,.85,126);
      if(s.mode==='life')s.life--;else s.time=Math.max(0,s.time-5);
      f.burst(o.x,o.y,rose,s.mode==='life'?'失去一颗心':'−5 秒',24,'spark');continue;
    }
    s.cut++;s.chain++;s.combo=.45;
    s.streak=(s.streak||0)+1;
    s.bestChain=Math.max(s.bestChain||0,s.chain);
    const perfect=!linked&&miss<=o.r*.21, critical=perfect&&s.chain>=3;
    if(perfect)s.perfect=(s.perfect||0)+1;
    if(!f.reduced&&(s.chain===4||o.boss))s.focus=.18;
    if(o.k===9){s.magnet=4;f.banner('磁力聚果',rose);}
    if(o.k===10){
      for(const dir of [-1,1])s.items.push({...o,dead:false,k:rand(5),vx:dir*128,vy:-255,r:17,hp:1,lock:.16,mini:true});
      f.banner('分裂成双',mint);
    }
    if(o.k===11){s.fever=5;s.rush=5;s.next=.12;f.banner('彩虹果潮 · 5 秒',lilac);}

    if(o.k===5){s.slow=4.5;f.flash(blue,.22,.24);f.banner('冰霜慢放!',blue,.85,118);}
    if(o.k===6){s.rush=4.5;f.flash(gold,.22,.24);f.banner('双倍狂欢果雨!',gold,.85,118);}
    const bonus=s.streak%10===0?20:0;
    const pts=((o.boss?50:2+Math.min(12,s.chain))+(perfect?3:0))*(s.rush>0?2:1)*(critical?2:1)+bonus;
    s.score+=pts;
    if(bonus)f.banner(s.streak+' 果无失误 +20',mint,.9,94);
    addSplat(s,o.x,o.y,inside[o.k],o.r);
    if(o.boss){f.flash(gold,.3,.26);f.shake(8,.3);f.ring(o.x,o.y,gold,95,.44);f.banner('切开巨果 +' + pts + '!',gold,.95,124);}
    else if(s.chain>=3&&!bonus&&o.k<5){f.shake(3.2,.14);f.ring(o.x,o.y,inside[o.k],62,.32);f.banner(s.chain+' 连切 ×'+(s.rush>0?2:1)+'!',gold,.7,114);}
    f.sound(o.k>=5?'rainbow':o.k===0?'melon':o.k===2?'crunch':'juice',{combo:s.chain,pan:o.x/170-1});
    f.burst(o.x,o.y,inside[o.k],o.boss?'果王 +'+pts:o.k===5?'冰霜慢放':o.k===6?'双倍果雨':critical?'暴击 +'+pts:perfect?'完美 +'+pts:s.chain>=2?s.chain+' 连切 +'+pts:'+'+pts,15,s.chain>=3||o.boss?'star':'mix');
    if(!f.reduced)for(const side of [-1,1])s.items.push({...o,half:side,dead:false,angle:Math.atan2(dy,dx),vx:o.vx-dy/Math.sqrt(d2)*side*120,vy:-130+dx/Math.sqrt(d2)*side*100,w:side*3});
    // Apply the parent reward before another cut can advance the streak.
    if(o.k===8){
      const targets=s.items.filter(q=>q.k<5&&!q.boss&&!q.dead&&!q.half&&q.y<455)
        .sort((a,b)=>Math.hypot(a.x-o.x,a.y-o.y)-Math.hypot(b.x-o.x,b.y-o.y)).slice(0,3);
      s.arcs=targets.map(q=>({x:o.x,y:o.y,u:q.x,v:q.y,t:.2}));
      for(const q of targets)cut(s,{x:q.x-12,y:q.y},{x:q.x+12,y:q.y},f,q);
      f.sound('zap');f.banner('闪电连锁',blue);
    }
  }
}
function fruit(p,k,r,half){
  const {g,dot,line,poly}=p;
  if(half){g.beginPath();g.rect(-r,-Math.max(0,-half)*r,r*2,r);g.clip();}
  if(!half)dot(1,4,r+1,'#1a163832');
  dot(0,0,r,skins[k]);
  if(k>=8&&!half){
    p.ring(0,0,r*.85,cream,1.6);
    if(k===8)poly([4,-17,-11,2,-2,2,-6,17,12,-4,3,-4],cream);
    if(k===9){
      g.beginPath();g.arc(0,2,9,0,Math.PI);g.lineWidth=6;g.strokeStyle=cream;g.stroke();
      for(const x of [-9,9]){line(x,2,x,-9,cream,6);line(x,-9,x,-6,ink,6);}
    }
    if(k===10)for(const i of [-1,1])dot(i*8,i*4,6,cream);
    if(k===11)for(let i=0;i<6;i++)p.at(0,0,i*Math.PI/3,()=>dot(9,0,6,colors[i]));
    dot(-r*.35,-r*.5,4,'#ffffff80',2);
    return;
  }
  if(k===7){
    line(0,-r,9,-r-10,gold,3);dot(10,-r-11,5.5,rose);dot(10,-r-11,2.6,gold);
    dot(0,0,r*.69,'#121626');line(-8,-8,8,8,rose,5);line(8,-8,-8,8,rose,5);
  }else if(half||k===1||k===3){
    dot(0,0,r*.88,cream);dot(0,0,r*.8,inside[k]);
    for(let i=0;i<10;i++)p.at(0,0,i*Math.PI/5,()=>{
      if(k===1){
        line(0,0,r*.77,0,cream,1.5);
        line(r*.38,3,r*.67,5,'#ffdd83',2.3);
      }else if(k===3){
        line(r*.19,0,r*.69,0,'#dcf678',2.4);dot(r*.42,0,2.2,ink,1);
      }else if(k===0||k===4)dot(r*(i%2?.45:.62),0,r*.085,ink,r*.044);
      else if(i%2)dot(r*.33,0,r*.12,'#97543c',1.8);
    });
    if(k===3||k===1)dot(0,0,r*.19,cream);
    if(half)line(-r*.85,0,r*.85,0,'#fffce793',2);
  }else{
    if(!k)for(let i=-1;i<2;i++)dot(i*r*.53,0,r*.09,'#238566',r*.84);
    if(k===5||k===6)for(let i=0;i<6;i++)p.at(0,0,i*1.047,()=>poly([0,0,-4,-8,0,-18,4,-8],cream));
    else poly([0,-r+4,6,-r-9,19,-r-9,13,-r],mint);
  }
  if(!half&&k<5){
    for(let i=0;i<9;i++)dot(Math.sin(i*2.4)*r*.67,Math.cos(i*3.7)*r*.65,1,'#fff7cb6b');
    g.beginPath();g.arc(0,0,r*.9,.2,1.7);g.strokeStyle='#67154130';g.lineWidth=r*.16;g.stroke();
  }
  if(!half){dot(-r*.38,-r*.44,r*.18,'#ffffff98',r*.11);dot(r*.35,r*.56,r*.28,'#0000001e',r*.11);}
}
function backdrop(s,p,t){
  const {sky,dot,line,box,poly,glow}=p,scene=s.scene||0;
  const [a,b]=[['#3b2461','#dc5664'],['#123e48','#72be88'],['#873f79','#ffad74'],['#145b80','#72c8ca']][scene];
  sky(s.slow>0?'#15618c':s.rush>0?'#59254f':a,s.rush>0?'#e66c3e':b,t);
  glow(254,82,85,gold,.32);dot(254,82,38,'#ffecba');
  if(!scene)for(let i=0;i<8;i++)poly([i*65-130,460,i*65-48,220+i%3*55,i*65+40,460],'#231d4b5c');
  if(scene===1){
    for(const x of [7,34,295,332,96,246]){
      const c=x<40||x>280?'#1239439c':'#1239433e';
      line(x,466,x+22,-10,c,11);
      for(let y=30;y<460;y+=72){
        const u=x+22-y/22;line(u-6,y,u+6,y,c,4);
        for(const i of [-1,1])poly([u,y,u+29*i,y-20,u+42*i,y-22,u+16*i,y-5],c);
      }
    }
  }
  if(scene===2){
    box(0,215,340,245,p.grad(215,245,'#d87e87','#204778'),0);
    for(let i=0;i<24;i++){
      const x=235+Math.sin(i*12+t)*i*2;
      line(x,220+i*5,x+10+i*.6,220+i*5,'#ffdc9955',2);
    }
    poly([0,270,74,359,340,438,340,460,0,460],'#ffc98188');
    for(let j=0;j<4;j++)line(2,367+j*9,340,422+j*9,'#ffefdf6a',2);
  }
  if(scene===3){
    for(let i=0;i<10;i++){
      const c=i%2?'#ffe8bf':'#e45652';box(i*34,-8,34,60,c,1);dot(i*34+17,52,17,c,14);
    }
    box(0,387,340,73,'#945442',0);
    for(let i=0;i<8;i++){
      const x=i*48;dot(x,391,24,'#2a8965');
      for(let j=-1;j<=1;j++)dot(x+j*12,391,2.8,'#1e594d',19);
    }
    box(0,405,340,18,'#bf7852',0);
  }
}
export default arcade({id:'orchard',name:'果雨飞刃',art:'🍊',accent:'#fa6c52',light:'#ffedc2',note:'果心暴击 · 彩虹果潮',live:true,continuous:true,
  how:'划过果心拿完美，三连后切中果心暴击，每十果无失误加 20 分。冰霜减速、金星双倍、闪电连锁、磁力聚果、分裂成双、彩虹果潮。巨果需五刀，躲开黑弹。'},{
  start,finish,moving:s=>!!s.mode,
  act(s,key,f){
    if(key==='scene'){
      const allowed=1+prizes.slice(0,3).filter(([n])=>n<=(s.points||0)).length;
      s.scene=((s.scene||0)+1)%allowed;
      if(allowed===1)f.banner('累计 80 分解锁竹林',gold,.8,120);
      f.sound('tap');return;
    }
    if(key==='blade4'&&!(s.points>=400)){f.banner('累计 400 分解锁萤火',gold,.8,120);return;}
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
    for(const name of ['magnet','fever','focus'])s[name]=Math.max(0,(s[name]||0)-dt);
    if(s.arcs)s.arcs=s.arcs.filter(a=>(a.t-=dt)>0);
    const d=dt*(s.focus>0?.18:s.slow>0?.48:1);
    if((s.next-=d)<=0)launch(s);
    for(const o of s.items){
      if(s.magnet>0&&o.k<5&&!o.dead&&!o.half)o.vx+=((170-o.x)*5-o.vx*2)*d;
      o.lock-=dt;o.angle+=o.w*d;o.x+=o.vx*d;o.y+=o.vy*d;o.vy+=870*d;
      if(!o.half&&o.x<o.r)o.vx=Math.abs(o.vx);
      if(!o.half&&o.x>340-o.r)o.vx=-Math.abs(o.vx);
      if(o.y>525&&o.vy>0){
        if(!o.dead&&!o.half&&o.k<5&&!o.mini)s.streak=0;
        if(!o.dead&&!o.half&&o.k<5&&!o.mini&&s.mode==='life'){s.life--;f.shake(5,.2);f.sound('flee');}
        o.dead=true;
      }
    }
    s.items=s.items.filter(o=>!o.dead);
    if(s.life<=0||s.mode!=='life'&&s.time<=0)f.end(s.life>0,'切开了 '+s.cut+' 颗水果');
  },
  draw(s,p,t){
    const {sky,box,dot,line,txt,at,btn,poly,hit,glow}=p;
    backdrop(s,p,t);
    if(!p.reduced)for(const a of s.arcs||[])p.bolt(a.x,a.y,a.u,a.v,cream,3);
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
      box(65,19,210,54,'#281737b0',25);
      txt('果 雨 飞 刃',170,46,27,cream);
      [0,2,1,3,4].forEach((k,i)=>at(37+i*66,158-44*Math.sin(i*.76+t*.8),i*.65+Math.sin(t+i)*.12,()=>fruit(p,k,25+i%2*10)));
      const bc=blades[s.blade]||blades[0];
      line(28,186,304,96,bc,11);line(28,186,304,96,cream,3.5);
      blades.forEach((c,i)=>{
        const x=13+i*64,locked=i===4&&!(s.points>=400);
        box(x,195,57,36,'#261439ba',14,s.blade===i?cream:'#ffffff24');
        if(locked)txt('400 分',x+28,213,12,mint);
        else{line(x+11,218,x+46,208,c,8);line(x+11,218,x+46,208,cream,2);}
        hit('blade'+i,x,191,57,44,bladeNames[i]+(locked?'，累计 400 分解锁':''));
      });
      const goal=prizes.find(([n])=>n>(s.points||0));
      box(20,408,300,43,'#181635dc',18);
      txt('‹  '+scenery[s.scene||0]+'  ›',81,429,14,cream,110);
      txt(goal?`累计 ${s.points||0} / ${goal[0]} · ${goal[1]}`:'已全部解锁',225,429,12,gold,158);
      hit('scene',20,406,300,46,'切换场景');
      ['三心挑战','限时狂欢 · 60 秒','悠闲果园 · 无炸弹'].forEach((a,i)=>btn(['life','time','zen'][i],a,40,241+i*55,260,colors[i],45));
      return;
    }
    box(10,10,320,38,'#211634c4',13,'#ffffff22');
    txt(s.mode==='life'?'♥ '.repeat(Math.max(0,s.life)):Math.max(0,Math.ceil(s.time))+' 秒',64,29,17,rose);
    txt(s.fever>0?'彩虹果潮 '+Math.ceil(s.fever):s.magnet>0?'磁力 '+Math.ceil(s.magnet):s.rush>0?'双倍果雨!':s.slow>0?'冰霜慢放':s.chain>=2?s.chain+' 连切!':'切果中',170,29,14.5,s.slow>0?blue:gold);
    txt(s.cut+' 果',280,29,14.5,cream);
    for(const o of s.items){
      if(o.dead)continue;
      at(o.x,o.y,o.angle,()=>fruit(p,o.k,o.r,o.half));
      if(o.boss&&!o.half)p.bar(o.x-35,o.y-60,70,o.hp/5,gold,6);
    }
    const bc=blades[s.blade]||blades[0];
    s.trail.forEach((q,i)=>{
      if(i){
        const a=s.trail[i-1],col=s.blade===3?colors[i%6]:bc;
        const width=Math.min(1.45,.62+Math.hypot(q.x-a.x,q.y-a.y)/38);
        line(a.x,a.y,q.x,q.y,col+'b8',q.t*82*width);
        line(a.x,a.y,q.x,q.y,cream,q.t*42);
        if(!p.reduced&&i%3===0&&q.t>.07)p.star(q.x+((i*7)%9-4),q.y+((i*11)%9-4),q.t*38,col);
      }
    });
  }
});
