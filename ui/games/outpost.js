import {arcade,range,shuffle,dist,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
import {hero,jobs} from './squad.js';
const cost=[6,8,7,10,7,11],traits=['阻挡两名敌人','远程连射','治疗受伤同伴','冰霜减速','近战阻挡','闪电溅射'];
const reachOf=k=>k===2?125:[0,4].includes(k)?56:116;
const cell=i=>({x:32+i%7*46,y:69+Math.floor(i/7)*48});
const path=[0,1,2,9,16,15,14,21,28,35,36,37,38,31,24,17,10,3,4,5,12,19,26,33,40,41];
function location(a){
  const i=Math.min(path.length-2,Math.floor(a.d)),u=cell(path[i]),v=cell(path[i+1]);
  a.x=u.x+(v.x-u.x)*(a.d-i);a.y=u.y+(v.y-u.y)*(a.d-i);
}
function start(){return {base:6,score:0,power:22,team:[],foes:[],shots:[],phase:'setup',wave:1,choice:0,cool:0,atk:1,speed:1,selUnit:-1};}
function legal(i,k){return path.includes(i)===(k===0||k===4)&&i!==0&&i!==41;}
const boosts=['攻击 +25%','基地 +2','补给 +14','星落清零'];
export default arcade({id:'outpost',name:'灯塔防线',art:'🏰',accent:'#f26761',light:'#ffebc4',note:'高地布阵 · 升星守塔',live:true,
  how:'卫士和剑客部署在道路阻敌，远程与药师部署在高地。点已部署队员可查看射程、升星强化或撤回。开战后用星落扫场，守住六波。'},{
  start,moving:s=>s.phase==='wave',
  act(s,k,f){
    if(k==='go'){s.phase='wave';s.left=5+s.wave*2;s.spawn=0;s.selUnit=-1;f.sound('bossWarn');f.banner('第 '+s.wave+' 波敌袭!',gold,.8,136);}
    else if(k==='speed')s.speed=3-s.speed;
    else if(k==='cast'){
      s.cool=13;
      for(const a of s.foes){a.hp-=34;f.burst(a.x,a.y,gold,'-34',8,'star');f.ring(a.x,a.y,lilac,42,.36);}
      f.flash(lilac,.28,.26);f.shake(7,.28);f.banner('星落天降!',lilac,.85,146);f.sound('nova');
    }else if(k.startsWith('gift')){
      const b=+k.at(-1);
      if(!b)s.atk*=1.25;if(b===1)s.base+=2;if(b===2)s.power+=14;if(b===3)s.cool=0;
      s.phase='setup';s.wave++;s.power+=6;s.selUnit=-1;for(const a of s.team)a.hp=a.max;f.sound('levelUp');
    }else if(k==='upUnit'){
      const u=s.team.find(o=>o.i===s.selUnit);
      if(!u)return;
      const upCost=cost[u.k];
      if((u.lv||1)>=3){f.burst(u.x,u.y,gold,'已满星');return;}
      if(s.power<upCost){f.burst(u.x,u.y,rose,'能量不够');return;}
      s.power-=upCost;u.lv=(u.lv||1)+1;u.max=Math.round(u.max*1.35);u.hp=u.max;
      f.sound('levelUp');f.ring(u.x,u.y,gold,44,.36);f.burst(u.x,u.y,gold,'★'+u.lv,12);
    }else if(k==='retreat'){
      const idx=s.team.findIndex(o=>o.i===s.selUnit);
      if(idx>=0){const old=s.team.splice(idx,1)[0];s.power+=Math.floor(cost[old.k]*(old.lv||1)/2);s.selUnit=-1;f.sound('flee');}
    }else if(k.startsWith('job')){s.choice=+k.at(-1);s.selUnit=-1;f.sound('select');}
    else{
      const i=+k,t=s.choice,old=s.team.find(o=>o.i===i);
      if(old){
        if(s.selUnit===i){s.selUnit=-1;f.sound('tap');}
        else{s.selUnit=i;f.sound('select');}
        return;
      }
      s.selUnit=-1;
      if(s.power<cost[t]||s.team.length>=9){f.burst(170,201,rose,s.team.length>=9?'部署上限 9 人':'能量不够');return;}
      const hp=t===0?135:82;s.power-=cost[t];s.team.push({...cell(i),i,k:t,lv:1,hp,max:hp,cd:0});
      f.sound('shipPlace');f.ring(cell(i).x,cell(i).y,mint,34,.3);f.burst(cell(i).x,cell(i).y,mint);
    }
  },
  step(s,dt,f){
    dt*=s.speed;
    const cold=s.cool>0;s.cool=Math.max(0,s.cool-dt);s.power=Math.min(99,s.power+dt*.58);
    s.shots=s.shots.filter(a=>(a.t-=dt)>0);
    if(s.left&&(s.spawn-=dt)<=0){
      const idx=s.left--;
      const boss=!s.left&&s.wave%3===0;
      const kind=boss?'boss':s.wave>=3&&idx%4===0?'armor':s.wave>=2&&idx%3===0?'runner':'normal';
      const hp=(20+10*s.wave)*(boss?5:kind==='armor'?1.65:kind==='runner'?.72:1);
      s.foes.push({d:0,hp,max:hp,boss,kind,slow:0});s.spawn=1.26-s.wave*.085;
      if(boss){f.banner('深渊领主降临!',rose,.95,146);f.shake(5,.25);}
    }
    for(const a of s.team)a.blocked=0;
    for(const a of s.foes){
      if(a.hp<=0)continue;
      a.slow-=dt;
      const block=s.team.find(u=>u.hp>0&&u.blocked<(u.k===0?2:u.k===4?1:0)&&path.indexOf(u.i)-a.d<.58&&path.indexOf(u.i)>=a.d);
      if(block){block.hp-=dt*(a.boss?23:a.kind==='armor'?13:10);block.blocked++;}
      else{
        const spd=a.boss?.87:a.kind==='runner'?1.52+s.wave*.1:a.kind==='armor'?.92+s.wave*.06:1.18+s.wave*.1;
        a.d+=dt*spd*(a.slow>0?.48:1);
      }
      if(a.d>=path.length-1){s.base-=a.boss?3:1;a.escaped=true;f.shake(5,.2);f.sound('hullHit');}
      location(a);
    }
    const before=s.team.length;s.team=s.team.filter(a=>a.hp>0);
    if(s.selUnit>=0&&!s.team.some(o=>o.i===s.selUnit))s.selUnit=-1;
    for(const a of s.team){
      if((a.cd-=dt)>0)continue;
      const heal=a.k===2,mult=1+((a.lv||1)-1)*.45;
      const target=heal?s.team.find(o=>o.hp<o.max&&dist(a,o)<125):s.foes.find(o=>o.hp>0&&!o.escaped&&dist(a,o)<reachOf(a.k));
      if(!target)continue;
      a.cd=[.8,.42,.8,.88,.43,.95][a.k];
      if(heal)target.hp=Math.min(target.max,target.hp+17*mult);
      else{
        target.hp-=[6,6,0,11,12,18][a.k]*s.atk*mult;
        if(a.k===3)target.slow=1.45;
        if(a.k===5)for(const b of s.foes)if(b!==target&&dist(b,target)<57){b.hp-=10*s.atk*mult;s.shots.push({a:{x:target.x,y:target.y},b:{x:b.x,y:b.y},c:lilac,t:.18,bolt:true});}
      }
      s.shots.push({a:{x:a.x,y:a.y},b:{x:target.x,y:target.y},c:colors[a.k],t:.17,bolt:a.k===5});f.sound(heal?'xp':'shoot');
    }
    for(const a of s.foes)if(!a.escaped&&a.hp<=0){s.score+=a.boss?120:a.kind==='armor'?18:10;s.power+=a.boss?4:.5;f.burst(a.x,a.y,gold,a.boss?'击破领主!':'',a.boss?16:5);}
    s.foes=s.foes.filter(a=>a.hp>0&&!a.escaped);
    if(s.base<=0)f.end(false,'防守到第 '+s.wave+' 波');
    else if(!s.left&&!s.foes.length){
      if(s.wave===6)f.end(true,'灯塔依然明亮',s.score+100*s.base);
      else{s.phase='gift';s.selUnit=-1;s.gifts=shuffle(range(4)).slice(0,3);f.sound('stageClear');}return true;
    }
    return before!==s.team.length||cold&&!s.cool;
  },
  draw(s,p,t){
    const {txt,dot,line,btn,box,hit,bar,poly,ring,glow}=p;p.sky('#22324c','#102235',t);
    txt('波次 '+s.wave+'/6',46,21,14,cream);txt('灯塔 '+s.base,136,21,14.5,rose);txt('能量 '+Math.floor(s.power),224,21,14.5,gold);
    if(s.phase!=='gift')btn('speed',s.speed+'×',285,5,47,blue,31);
    for(let i=0;i<42;i++){
      const {x,y}=cell(i),ok=legal(i,s.choice),road=path.includes(i);
      box(x-22,y-23,44,46,road?'#8d6653':ok?'#2f6f6e':'#1c454a',8,s.selUnit===i?gold:null);
      if(!road){dot(x+10,y+12,3.5,'#ffffff16');dot(x+6,y+6,2.5,'#ffffff16');}
      if(s.phase!=='gift'&&(ok||s.team.some(o=>o.i===i)))hit(String(i),x-22,y-22,44,45,'部署或查看 '+(i+1));
    }
    path.forEach((i,j)=>{
      const {x,y}=cell(i),b=cell(path[j+1]??i);
      line(x,y,b.x,b.y,'#c69368',22);if(legal(i,s.choice))dot(x,y,3.5,cream);
    });
    // Portal entry & glowing lighthouse with sweeping golden searchlight beam!
    glow(32,69,24,lilac,.46);dot(32,69,14,'#2f1847');ring(32,69,10+Math.sin(t*5)*2,rose,2);
    const beamA=-2.2+Math.sin(t*.9)*.85;
    poly([308,292,308+Math.cos(beamA-.14)*165,292+Math.sin(beamA-.14)*165,308+Math.cos(beamA+.14)*165,292+Math.sin(beamA+.14)*165],'#ffe8991c');
    glow(308,309,32,gold,.46);poly([298,324,303,294,313,294,318,324],cream);box(301,290,14,7,rose,2);
    dot(308,292,5+Math.sin(t*6)*1.5,gold);
    // Attack range circle for selected unit
    const selU=s.team.find(o=>o.i===s.selUnit);
    if(selU){
      glow(selU.x,selU.y,reachOf(selU.k),colors[selU.k],.14);
      ring(selU.x,selU.y,reachOf(selU.k),gold,1.6,.75);
    }
    for(const a of s.team){
      hero(p,a.x,a.y,a.k,15.5);
      bar(a.x-16,a.y-22,32,a.hp/a.max,mint,4);
      if((a.lv||1)>1)txt('★'.repeat(a.lv),a.x,a.y+18,9.5,gold);
    }
    for(const a of s.foes){
      const y=a.y+Math.sin(t*11+a.d)*1.5;
      if(a.boss){
        glow(a.x,y,24,rose,.38);
        poly([a.x-14,y-8,a.x-10,y-21,a.x-4,y-10],gold);poly([a.x+14,y-8,a.x+10,y-21,a.x+4,y-10],gold);
        dot(a.x,y,15,'#4c163a');dot(a.x-5,y-2,3,gold);dot(a.x+5,y-2,3,gold);
        bar(a.x-18,y-24,36,a.hp/a.max,rose,4.5);
      }else if(a.kind==='armor'){
        box(a.x-11,y-11,22,22,'#5e2438',5,gold);dot(a.x,y,4,rose);
        bar(a.x-12,y-17,24,a.hp/a.max,gold,3.5);
      }else if(a.kind==='runner'){
        poly([a.x,y-11,a.x+10,y+8,a.x-10,y+8],blue,cream);dot(a.x,y+1,2.5,ink);
        bar(a.x-10,y-16,20,a.hp/a.max,blue,3.5);
      }else{
        dot(a.x,y,9.5,'#461e40');dot(a.x,y,3,a.slow>0?blue:rose);
        bar(a.x-10,y-15,20,a.hp/a.max,rose,3.5);
      }
      if(a.slow>0)ring(a.x,y,a.boss?19:13,blue,1.8,.8);
    }
    for(const q of s.shots){
      if(q.bolt)p.bolt(q.a.x,q.a.y,q.b.x,q.b.y,q.c,2.8);
      else line(q.a.x,q.a.y,q.b.x,q.b.y,q.c,4);
    }
    if(s.phase==='gift'){
      txt('守住了！选择一项战备补给',170,361,16,gold);
      s.gifts.forEach((b,i)=>btn('gift'+b,boosts[b],8+i*109,387,104,colors[i],50));return;
    }
    if(selU){
      box(10,340,320,58,'#101d36eb',12,gold);
      hero(p,36,369,selU.k,16);
      txt(jobs[selU.k]+' ★'+(selU.lv||1)+' · '+traits[selU.k],118,358,12.5,cream,136);
      txt('生命 '+Math.ceil(selU.hp)+'/'+selU.max,118,378,11.5,mint,136);
      if((selU.lv||1)<3)btn('upUnit','升星 '+cost[selU.k],192,350,70,gold,38);
      btn('retreat','撤回',268,350,54,rose,38);
    }else{
      jobs.forEach((name,k)=>{
        const x=9+54*k;box(x,340,50,59,k===s.choice?'#3e526e':ink,9,k===s.choice?gold:'#ffffff1a');
        hero(p,x+25,360,k,14);txt(name+cost[k],x+25,386,11.5,cost[k]<=s.power?cream:rose);
        hit('job'+k,x,340,50,59,name);
      });
    }
    txt(traits[s.choice],86,428,13.5,mint);
    if(s.phase==='setup')btn('go','开战',172,408,158,gold,40,true);
    else if(!s.cool)btn('cast','星落扫场',172,408,158,lilac,40,true);
    else txt('星落充能 '+Math.ceil(s.cool)+' 秒',248,428,13.5,cream);
  }
});
