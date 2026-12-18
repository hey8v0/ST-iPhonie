import {arcade,range,rand,shuffle,dist,clamp,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
export const jobs=['卫士','弩手','药师','冰法','剑客','雷使'];
const bonds=[
  {pair:[0,3],name:'霜盾',desc:'卫+冰',c:blue},
  {pair:[1,4],name:'锋刃',desc:'弩+剑',c:rose},
  {pair:[2,5],name:'灵雷',desc:'药+雷',c:mint},
];
const relics=[
  {id:'haste',name:'星辉迅捷',desc:'全队攻速 +22%'},
  {id:'crit',name:'星芒暴击',desc:'25% 概率造成双倍伤害'},
  {id:'vamp',name:'圣光汲取',desc:'击杀回复 22% 生命'},
  {id:'shield',name:'开战护佑',desc:'全队生命上限 +20%'},
];
export function hero(p,x,y,k,r,foe=false){
  const {dot,line,box,poly,at}=p,c=foe?'#ee7174':colors[k];
  at(x,y,0,()=>{
    dot(0,18,19,'#08153259',5);
    poly([-16,14,-8,-12,8,-12,16,14,0,19],c);
    if(k===3||k===5)poly([-20,-8,5,-29,18,-8],c);
    else{dot(0,-6,16,c,15);if(k===4)line(0,-17,-9,-24,rose,6);}
    box(-12,-11,24,13,ink,6);
    for(const i of [-1,1])line(i*5,-6,i*5,-3,cream,2.6);
    if(k===0){poly([-21,1,-10,-2,1,1,-2,13,-10,19,-18,13],gold);line(-10,3,-10,13,ink,3);}
    else if(k===1){line(10,-9,21,2,gold,4);line(21,2,10,13,gold,4);line(10,-9,10,13,cream,1);}
    else if(k===4){line(8,16,22,-10,cream,5);line(7,6,18,12,gold,4);}
    else{line(15,-9,15,18,gold,3);dot(15,-9,7,c);if(k===2){line(12,-9,18,-9,ink);line(15,-12,15,-6,ink);}else dot(15,-9,3,cream);}
  },r/20);
}
const roll=()=>range(3).map(()=>rand(6));
const hasBond=(list,b)=>list.some(t=>t.k===b.pair[0])&&list.some(t=>t.k===b.pair[1]);
function start(){
  const s={score:0,coins:9,round:1,hearts:3,team:[],shop:roll(),sel:-1,phase:'shop',locked:false,streak:0,
    relic:null,relicOffer:null,note:'招募同伴，凑齐羁绊激活 +35% 攻击'};
  s.foes=enemy(s);return s;
}
function enemy(s){
  const cells=shuffle(range(8));return range(Math.min(6,2+Math.floor(s.round/2))).map(i=>({k:(s.round+i*2+i*i)%6,stars:1+Math.floor((s.round-1+i%2)/4),cell:cells[i]}));
}
function build(s,a,foe){
  const hpMult=!foe&&s.relic==='shield'?1.2:1;
  return a.map(({k,cell,stars})=>{
    const bond=a.filter(t=>t.k%3===k%3).length>=2;
    const hp=((k===0?48:k===4?35:26)+stars*9)*(foe?(.78+s.round*.044):hpMult);
    return {x:52+cell%4*79,y:(foe?75:238)+Math.floor(cell/4)*74,k,hp,max:hp,mp:0,hit:0,foe,stars,bond,
      atk:(k===4?9:6)*stars*(bond?1.35:1),reach:k===0||k===4?48:169,cd:rand(6)/10};
  });
}
function pos(i){return {x:52+i%4*79,y:238+Math.floor(i/4)*74};}
export default arcade({id:'squad',name:'星灯自走棋',art:'⚔️',accent:'#4b8af2',light:'#ebe0ff',note:'羁绊、大招、利息连胜',live:true,
  how:'招募耗三金，同职业重复招募升星，可锁定商店并享每 5 金 +1 利息与连胜奖。霜盾/锋刃/灵雷羁绊激活增伤，满蓝释放职业大招，坚持八轮。'},{
  start,moving:s=>s.phase==='fight',
  act(s,k,f){
    if(s.phase!=='shop')return;
    if(k==='relic'&&s.relicOffer){
      s.relic=s.relicOffer.id;s.note='已激活祝福：'+s.relicOffer.name+'（'+s.relicOffer.desc+'）';
      f.banner('获得祝福 · '+s.relicOffer.name+'!',gold,.9,150);f.flash(gold,.22,.22);f.sound('rainbow');
      s.relicOffer=null;return;
    }
    if(k==='lock'){s.locked=!s.locked;s.note=s.locked?'已锁定商店，下轮保留':'已解除商店锁定';f.sound('select');}
    else if(k==='roll'){s.shop=roll();s.coins--;s.locked=false;f.sound('deal');}
    else if(k==='sell'){s.coins+=s.team[s.sel].stars*2;s.team.splice(s.sel,1);s.sel=-1;f.sound('coin');}
    else if(k==='battle'){
      s.units=build(s,s.team,false).concat(build(s,s.foes,true));s.phase='fight';s.sel=-1;s.elapsed=0;s.shots=[];f.sound('bossWarn');
    }else if(k.startsWith('buy')){
      const i=+k.at(-1),kind=s.shop[i],unit=s.team.find(t=>t.k===kind);
      if(unit?.stars>=3){s.note='已达三星满星';return;}
      if(!unit&&s.team.length>=5){s.note='已满员 5 人，可选中棋子出售';return;}
      if(unit)unit.stars++;else s.team.push({k:kind,stars:1,cell:range(8).find(c=>!s.team.some(q=>q.cell===c))});
      s.coins-=3;s.shop[i]=-1;s.note=jobs[kind]+(unit?' 升至 '+unit.stars+' 星!':' 加入队伍');
      const a=pos((unit||s.team.at(-1)).cell);
      f.burst(a.x,a.y,gold,unit?'★'.repeat(unit.stars):'',unit?14:8);
      if(unit)f.ring(a.x,a.y,gold,48,.36);
      f.sound(unit?'levelUp':'coin');
    }else{
      const idx=s.team.findIndex(t=>t.cell===+k);
      if(s.sel<0)s.sel=idx;
      else{if(idx>=0)s.team[idx].cell=s.team[s.sel].cell;s.team[s.sel].cell=+k;s.sel=-1;}
      f.sound('shipPlace');
    }
  },
  step(s,dt,f){
    s.elapsed+=dt;s.shots=s.shots.filter(q=>(q.t-=dt)>0);
    const units=s.units;
    for(const a of units){
      if(a.hp<=0)continue;
      a.lunge=Math.max(0,(a.lunge||0)-dt);
      a.hit=Math.max(0,(a.hit||0)-dt);
      const enemies=units.filter(b=>a.foe!==b.foe&&b.hp>0).sort((u,v)=>dist(a,u)-dist(a,v));
      const b=enemies[0];if(!b)continue;
      const d=dist(a,b);a.cd-=dt;
      if(d>a.reach){a.x+=(b.x-a.x)/d*dt*64;a.y+=(b.y-a.y)/d*dt*64;}
      else if(a.cd<=0){
        const spdMul=!a.foe&&s.relic==='haste'?.78:1;
        a.cd=(a.k===4?.58:1)*spdMul;a.lunge=.18;
        a.mp=(a.mp||0)+1;
        const ult=a.mp>=4;if(ult)a.mp=0;
        const crit=!a.foe&&s.relic==='crit'&&rand(4)===0;
        const dmgBase=a.atk*(crit?2:1);
        const ally=a.k===2&&units.find(u=>u.foe===a.foe&&u.hp>0&&u.hp<u.max*.62&&s.elapsed<14);
        if(ult){
          if(a.k===0){a.hp=Math.min(a.max,a.hp+a.max*.28);f.ring(a.x,a.y,gold,46,.34);f.sound('equip');}
          else if(a.k===1){
            for(const t of enemies.slice(0,2)){t.hp-=dmgBase*1.35;t.hit=.12;s.shots.push({x:a.x,y:a.y,u:t.x,v:t.y,c:gold,t:.24,w:5});}
            f.sound('shoot');
          }else if(a.k===2){
            for(const u of units.filter(u=>u.foe===a.foe&&u.hp>0)){u.hp=Math.min(u.max,u.hp+a.atk*1.4);s.shots.push({x:a.x,y:a.y,u:u.x,v:u.y,c:mint,t:.24,w:4});}
            f.ring(a.x,a.y,mint,58,.36);f.sound('potion');
          }else if(a.k===3){
            for(const t of enemies.slice(0,3)){t.hp-=dmgBase*1.1;t.hit=.12;t.cd+=.45;s.shots.push({x:a.x,y:a.y,u:t.x,v:t.y,c:blue,t:.24,w:4});}
            f.ring(b.x,b.y,blue,54,.36);f.sound('nova');
          }else if(a.k===4){
            b.hp-=dmgBase*1.9;b.hit=.15;f.ring(b.x,b.y,rose,48,.34);f.burst(b.x,b.y,rose,'绝斩!',9,'star');f.sound('sword');
          }else{
            for(const t of enemies.slice(0,3)){t.hp-=dmgBase*1.25;t.hit=.12;s.shots.push({x:a.x,y:a.y,u:t.x,v:t.y,c:lilac,t:.26,w:4,bolt:true});}
            f.sound('zap');
          }
        }else if(ally){
          ally.hp=Math.min(ally.max,ally.hp+a.atk*1.4);
          s.shots.push({x:a.x,y:a.y,u:ally.x,v:ally.y,c:mint,t:.18,w:4});
          f.sound('potion');
        }else{
          b.hp-=dmgBase;b.hit=.1;if(a.k===3)b.cd+=.22;if(a.k===5&&enemies[1]){enemies[1].hp-=dmgBase*.5;enemies[1].hit=.1;}
          s.shots.push({x:a.x,y:a.y,u:b.x,v:b.y,c:crit?gold:colors[a.k],t:.18,w:4,bolt:a.k===5});
          if(crit)f.burst(b.x,b.y,gold,'暴击!',5,'star');
          f.sound('clack');
        }
        if(b.hp<=0){
          if(!a.foe&&s.relic==='vamp')a.hp=Math.min(a.max,a.hp+a.max*.22);
          f.burst(b.x,b.y,gold,'',10,'star');
        }
      }
    }
    s.units=units.filter(q=>q.hp>0);
    for(let i=0;i<s.units.length;i++)for(let j=0;j<i;j++){
      const a=s.units[i],b=s.units[j],gap=dist(a,b);
      if(gap>=40)continue;
      const force=(40-gap)*Math.min(.5,dt*16);
      const dx=gap?(a.x-b.x)*force/gap:force,dy=gap?(a.y-b.y)*force/gap:0;
      a.x=clamp(a.x+dx,26,314);b.x=clamp(b.x-dx,26,314);
      a.y=clamp(a.y+dy,62,335);b.y=clamp(b.y-dy,62,335);
    }
    const won=!s.units.some(q=>q.foe);
    if(won||!s.units.some(q=>!q.foe)||s.elapsed>28){
      const interest=Math.min(3,Math.floor(s.coins/5));
      if(won){s.streak=(s.streak||0)+1;s.score+=s.round*55+s.streak*10;}else{s.streak=0;s.hearts--;}
      if(!s.hearts||s.round===8){f.end(s.hearts>0,'守住了 '+s.score+' 分（第 '+s.round+' 轮）');return true;}
      const bonus=s.streak>=2?Math.min(3,s.streak-1):0;
      const gain=(won?6:7)+interest+bonus;
      s.round++;s.foes=enemy(s);s.coins+=gain;s.phase='shop';
      if(!s.relic&&s.round===3)s.relicOffer=relics[rand(relics.length)];
      if(!s.locked)s.shop=roll();s.locked=false;
      s.note=(won?'胜':'负')+' · +'+(won?6:7)+'金'+(interest?' 利息+'+interest:'')+(bonus?' 连胜+'+bonus:'');
      f.banner(won?(s.streak>=2?s.streak+' 连胜! +'+gain+'金':'本轮胜利! +'+gain+'金'):'失守一轮 · 补给 +'+gain+'金',won?gold:rose,.9,150);
      f.sound(won?'stageClear':'flee');return true;
    }
  },
  draw(s,p,t){
    const {txt,box,btn,hit,line,bar,glow}=p;p.sky('#342a56','#122940',t);
    txt('第 '+s.round+'/8 轮',48,18,14,cream);
    txt('♥ '.repeat(s.hearts),146,18,16,rose);
    const interest=Math.min(3,Math.floor(s.coins/5));
    txt(s.coins+'金'+(interest?'(+'+interest+')':''),276,18,14,gold);
    for(let i=0;i<16;i++){
      const {x,y}=pos(i%8),v=y-(i<8?163:0);
      const sel=i>=8&&s.sel>=0&&s.team[s.sel]?.cell===i-8;
      box(x-37,v-34,74,68,i<8?'#5d3554':'#1d4f6a',12,sel?gold:'#ffffff22');
      if(s.phase==='shop'&&i>=8)hit(String(i-8),x-37,v-34,74,68,'位置 '+(i-7));
    }
    // Live Synergy Ribbon between top & bottom boards
    bonds.forEach((b,i)=>{
      const on=hasBond(s.team,b),x=14+i*106;
      if(on)glow(x+50,192,42,b.c,.28);
      box(x,182,100,20,on?'#173a4ee6':'#0c162eb8',10,on?b.c:'#ffffff1e');
      txt((on?'★ ':'')+b.name+'('+b.desc+')',x+50,192,10.5,on?gold:'#97a3bf',94);
    });
    if(s.phase==='fight'){
      for(const a of s.units){
        if(a.bond)glow(a.x,a.y,22,colors[a.k],.28);
        hero(p,a.x,a.y+(a.foe?1:-1)*(a.lunge||0)*35,a.k,18,a.foe);
        if(a.hit>0)p.dot(a.x,a.y,17,'#ffffff55');
        bar(a.x-18,a.y-28,36,a.hp/a.max,a.foe?rose:mint,5);
        bar(a.x-18,a.y-22,36,(a.mp||0)/4,blue,3);
      }
      for(const q of s.shots){
        if(q.bolt)p.bolt(q.x,q.y,q.u,q.v,q.c,3);
        else line(q.x,q.y,q.u,q.v,q.c,q.t*(q.w||4)*5.5);
      }
      box(78,382,184,30,'#0c1630cc',14,'#ffffff24');
      txt('交战中 · '+Math.floor(s.elapsed)+' 秒',170,397,15,gold);return;
    }
    for(const [list,foe] of [[s.foes,true],[s.team,false]])for(const u of list){
      const {x,y}=pos(u.cell),v=y-(foe?163:0);
      if(!foe&&bonds.some(b=>b.pair.includes(u.k)&&hasBond(s.team,b)))glow(x,v-4,25,colors[u.k],.28);
      hero(p,x,v-5,u.k,18,foe);
      txt(jobs[u.k]+'★'.repeat(u.stars),x,v+22,11,u.stars>=2?gold:cream);
    }
    if(s.relicOffer)btn('relic','领取星辉祝福：'+s.relicOffer.name+'（'+s.relicOffer.desc+'）',12,333,316,lilac,22,true);
    else txt(s.relic?'祝福「'+relics.find(r=>r.id===s.relic)?.name+'」 · '+s.note:s.note,170,347,11.5,s.relic?gold:mint,322);
    s.shop.forEach((k,i)=>{
      if(k<0)return;
      const x=9+i*109,up=s.team.some(u=>u.k===k&&u.stars<3);
      box(x,358,103,46,up?'#2a3a58':ink,11,up?gold:s.locked?blue:'#ffffff22');
      hero(p,x+23,381,k,15);txt(jobs[k]+(up?' ↑':' 3金'),x+68,381,12.5,s.coins>=3?gold:'#959ba9',62);
      if(s.coins>=3)hit('buy'+i,x,358,103,46,'招募'+jobs[k]);
    });
    if(s.coins)btn('roll','换牌 1金',8,412,78,blue,37);
    btn('lock',s.locked?'已锁':'锁店',91,412,56,s.locked?lilac:ink,37);
    if(s.sel>=0)btn('sell','出售',152,412,56,rose,37);
    if(s.team.length)btn('battle','开始战斗',214,412,118,gold,37,true);
  }
});
