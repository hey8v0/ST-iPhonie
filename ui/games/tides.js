import {arcade,range,pick,rand,shuffle,wait,colors,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
// A relay duel with named elemental reactions (蒸发/冻结/超导/绽放/结晶).
const units=['潮汐','焰心','晨星','霜羽','荆棘','流沙'];
const elems=['水','火','雷','冰','草','岩'];
const spells=['愈合','强袭','换防','屏障','回响'];
function side(team){return {team,hp:[12,12,12],charge:[0,0,0],front:0,mark:-1,guard:0,hand:shuffle(range(15).map(i=>i%5)),cards:[]};}
function refill(a){while(a.cards.length<3)a.cards.push(a.hand.shift()??rand(5));}
function start(){return {phase:'pick',choice:[],score:0,turn:0,round:1,note:'点选三位同伴，首位先出场'};}
function cost(k){return k==='ult'?3:k==='skill'?2:k==='free'?0:1;}
function reactionOf(m,k){
  const pair=[m,k].sort((x,y)=>x-y).join(',');
  if(pair==='0,1')return {name:'蒸发',bonus:3,kind:'vapor',c:gold};
  if(pair==='0,3'||pair==='1,3')return {name:pair==='0,3'?'冻结':'融化',bonus:2,kind:'chill',c:blue};
  if(m===2||k===2)return {name:'超导',bonus:2,kind:'shock',c:lilac};
  if(m===4||k===4)return {name:'绽放',bonus:2,kind:'bloom',c:mint};
  if(m===5||k===5)return {name:'结晶',bonus:2,kind:'crystal',c:gold};
  return {name:'共鸣',bonus:2,kind:'chain',c:gold};
}
function hit(a,b,d,f,s,isUlt=false){
  const k=a.team[a.front],r=b.front,chain=b.mark>=0&&b.mark!==k;
  const rx=chain?reactionOf(b.mark,k):null;
  const raw=d+(rx?rx.bonus:0)+(a.boost||0);
  const dmg=Math.max(0,raw-b.guard);b.guard=Math.max(0,b.guard-raw);
  b.hp[r]=Math.max(0,b.hp[r]-dmg);b.mark=chain?-1:k;a.boost=0;
  // Apply signature elemental reaction secondary effects!
  let extraTag='';
  if(rx){
    if(rx.kind==='chill'){b.charge[r]=Math.max(0,b.charge[r]-1);extraTag='·削充能';}
    else if(rx.kind==='shock'){
      b.hp.forEach((h,idx)=>{if(idx!==r&&h>0)b.hp[idx]=Math.max(1,h-1);});
      extraTag='·溅射全体';
    }else if(rx.kind==='bloom'){a.hp[a.front]=Math.min(12,a.hp[a.front]+2);extraTag='·回血+2';}
    else if(rx.kind==='crystal'){a.guard+=2;extraTag='·护盾+2';}
  }
  const who=s.turn?'对方':'我方';
  f.motion(s.turn?'enemy':'player',.28);
  s.note=who+units[k]+(rx?' ['+rx.name+extraTag+'] ':' 命中 ')+'−'+dmg;
  if(!s.turn)s.score+=dmg*3+(rx?6:0);
  const tx=60+110*r,ty=s.turn?296:95;
  f.burst(tx,ty,rx?rx.c:colors[k],(rx?rx.name+' ':'')+'−'+dmg,rx||isUlt?22:14);
  if(rx||isUlt){
    f.ring(tx,ty,rx?rx.c:gold,isUlt?78:58,.4);
    f.shake(isUlt?7:4.5,.24);
    f.banner(isUlt?(who+units[k]+' · 绝技爆发!'):(rx.name+'反应'+extraTag+'!'),rx?rx.c:gold,.82,168);
  }
  f.sound(rx||isUlt?'nova':'zap');
  if(!b.hp[r]){
    b.front=b.hp.findIndex(n=>n>0);b.mark=-1;
    if(b.front<0){b.front=r;f.end(!s.turn,who+'队伍获胜',s.score+(!s.turn?60:0));}
  }
}
function move(s,k,f){
  const a=s.sides[s.turn],b=s.sides[1-s.turn],i=a.front;
  s.energy-=cost(k);
  if(k.startsWith('swap')){
    a.front=+k.at(-1);a.mark=-1;s.note=units[a.team[a.front]]+' 接力上场';f.sound('flipDisc');
  }else if(k.startsWith('card')){
    const c=a.cards.splice(+k.at(-1),1)[0];
    if(c===0)a.hp[i]=Math.min(12,a.hp[i]+4);
    if(c===1)a.boost=(a.boost||0)+2;
    if(c===2){a.guard+=2;a.mark=-1;}
    if(c===3)a.guard+=3;
    if(c===4)a.charge[i]=Math.min(3,a.charge[i]+2);
    s.note=(s.turn?'对方':'我方')+' 使用了 '+spells[c];f.sound('potion');
  }else if(k==='pass')s.energy=0;
  else{
    const ult=k==='ult',skill=k==='skill',kind=a.team[i]%3;
    a.charge[i]=ult?0:Math.min(3,a.charge[i]+1);
    if(skill&&kind===0)a.hp[i]=Math.min(12,a.hp[i]+2);
    if(skill&&kind===2)a.guard+=2;
    hit(a,b,ult?8:skill?(kind===1?5:3):2,f,s,ult);
  }
  if(s.result)return;
  if(!s.energy){
    s.turn=1-s.turn;s.energy=3;
    if(!s.turn)s.round++;
    refill(s.sides[s.turn]);
  }
  if(s.turn)wait(s);
}
export default arcade({id:'tides',name:'六曜战记',art:'🔮',accent:'#f28a3d',light:'#fff0c4',note:'元素反应 · 三人接力战',
  how:'每轮三点行动力。不同元素连续命中可触发蒸发(+3伤)、冻结(削充能)、超导(溅射)、绽放(回血)、结晶(加盾)五大反应！换人耗一并清除自身印记。'},{
  start,act(s,k,f){
    if(s.wait)return;
    if(s.phase==='pick'){
      if(k==='begin'){
        s.phase='duel';s.sides=[side(s.choice),side(shuffle(range(6)).slice(0,3))];refill(s.sides[0]);s.energy=3;s.note='我方先手，挂上元素印记吧';f.sound('deal');
      }else{if(s.choice.includes(+k))s.choice=s.choice.filter(i=>i!==+k);else if(s.choice.length<3)s.choice.push(+k);f.sound('select');}
      return;
    }
    if(k==='cpu'){
      const [b,a]=s.sides,i=a.front,j=a.hp.findIndex((n,q)=>q!==i&&n>0);
      if(a.charge[i]>=3&&s.energy===3)k='ult';
      else if(s.energy===3&&a.hp[i]<=4&&a.cards.includes(0))k='card'+a.cards.indexOf(0);
      else if(s.energy===3&&b.mark===a.team[i]&&j>=0&&rand(3))k='swap'+j;
      else if(s.energy===3&&a.cards.includes(1))k='card'+a.cards.indexOf(1);
      else k=s.energy>=2?'skill':'basic';
    }
    move(s,k,f);
  },
  draw(s,p,t){
    const {box,txt,btn,face,hit,dot,bar,glow}=p;p.sky('#2f2554','#111d36',t);
    if(s.phase==='pick'){
      txt(s.note,170,28,15.5,gold);
      units.forEach((name,i)=>{
        const x=12+i%3*108,y=56+Math.floor(i/3)*152,c=colors[i],q=s.choice.indexOf(i);
        if(q>=0)glow(x+49,y+68,62,c,.28);
        box(x,y,99,140,q<0?ink:c,14,q>=0?cream:c);
        face(x+49,y+46,i,28,q>=0?'happy':'normal',q>=0);
        txt(name,x+49,y+91,16.5,q<0?c:ink);
        txt(elems[i]+' · '+['回血','爆发','护盾'][i%3],x+49,y+116,12,q<0?cream:ink);
        if(q>=0){box(x+6,y+6,22,22,ink,11);txt(q+1,x+17,y+17,13,gold);}
        hit(String(i),x,y,99,140,name);
      });
      if(s.choice.length===3)btn('begin','队伍出发',34,390,272,gold,44,true);else txt('已选择 '+s.choice.length+' / 3 位角色',170,411,14,cream);
      return;
    }
    txt('第 '+s.round+' 轮 · '+(s.turn?'对方':'我方')+'行动',112,20,14,cream);
    range(3).forEach(i=>{
      if(i<s.energy)glow(244+i*27,20,13,gold,.4);
      dot(244+i*27,20,8,i<s.energy?gold:'#192544');
    });
    s.sides.forEach((a,j)=>a.team.forEach((k,i)=>{
      const x=10+i*110,y=j?41:221,c=colors[k],front=a.front===i;
      if(front&&a.hp[i])glow(x+50,y+52,58,c,.22);
      box(x,y,100,111,front?'#3c486e':ink,13,front?gold:'#ffffff1f');
      if(a.hp[i])face(x+50,y+34+(front?(j?1:-1)*17*p.motion(j?'enemy':'player')**2:0),k,21,a.hp[i]<=3?'shock':'normal',front);
      else face(x+50,y+34,k,20,'out',false);
      txt(units[k]+' '+a.hp[i],x+50,y+69,13.5,c);
      bar(x+10,y+84,80,a.hp[i]/12,c,5.5);bar(x+10,y+96,80,a.charge[i]/3,gold,4);
      // Element badge top-right
      box(x+74,y+6,20,18,'#0d1734cc',6,c);txt(elems[k],x+84,y+15,10,c);
      // Afflicted elemental mark orb top-left
      if(front&&a.mark>=0){
        glow(x+16,y+15,14,colors[a.mark],.5);
        dot(x+16,y+15,9,colors[a.mark]);txt(elems[a.mark],x+16,y+15.5,10,ink);
      }
      if(!s.turn&&!j&&!front&&a.hp[i])hit('swap'+i,x,y,100,111,'换上'+units[k]);
    }));
    // Live reaction preview banner if player can trigger one right now!
    const a=s.sides[0],foe=s.sides[1];
    const canRx=!s.turn&&foe.mark>=0&&foe.mark!==a.team[a.front]?reactionOf(foe.mark,a.team[a.front]):null;
    box(14,160,312,26,'#0d1734cc',12,canRx?canRx.c:'#ffffff20');
    txt(canRx?'可触发【'+canRx.name+'】元素反应！':s.note,170,173,13.5,canRx?canRx.c:gold,300);
    txt('我方盾 '+a.guard+'   强袭 +'+(a.boost||0)+'   敌方盾 '+foe.guard,170,202,12.5,mint);
    if(s.turn){txt('对方正在行动…',170,390,15,cream);return;}
    a.cards.forEach((c,i)=>btn('card'+i,spells[c]+' · 1',10+i*110,346,100,colors[c],37));
    btn('basic','普攻 1',10,398,80,cream,40);
    if(s.energy>=2)btn('skill',['汲取','烈击','坚守'][a.team[a.front]%3]+' 2',96,398,80,mint,40);
    if(a.charge[a.front]>=3&&s.energy===3)btn('ult','绝技 3',182,398,80,gold,40,true);
    btn('pass','结束',268,398,62,ink,40);
  }
});
