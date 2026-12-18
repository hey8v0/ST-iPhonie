import {arcade,range,rand,shuffle,clamp,wait,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
const rank=c=>Math.floor(c/4)+(c===53?1:0);
const names=['3','4','5','6','7','8','9','10','J','Q','K','A','2','小王','大王'];
const people=['你','阿七','豆子'];
const sort=a=>a.sort((a,b)=>a-b);
function groups(hand){const a=range(15).map(()=>[]);for(const c of hand)a[rank(c)].push(c);return a;}
export function combo(hand){
  if(!hand.length)return null;
  const g=groups(hand),r=range(15).filter(i=>g[i].length),n=hand.length;
  const result=(kind,high)=>({kind,high,n});
  if(r.length===1)return result(['','单张','对子','三张','炸弹'][n],r[0]);
  if(n===2&&r[0]===13)return result('王炸',14);
  const four=r.find(i=>g[i].length===4);
  if(four!=null){
    if(n===6)return result('四带二',four);
    if(n===8&&r.filter(i=>g[i].length===2).length===2)return result('四带两对',four);
  }
  for(let size=1;size<=3;size++){
    for(const first of r){
      for(let i=first;i<=12&&g[i].length>=size;i++){
        const len=i-first+1;
        if(len>1&&i===12)break;
        if(size===1&&len>=5&&n===len)return result('顺子',i);
        if(size===2&&len>=3&&n===2*len)return result('连对',i);
        if(size!==3)continue;if(g[i].length>3)break;
        if(n===len*3)return result('飞机',i);
        if(n===len*4)return result(len===1?'三带一':'飞机带单',i);
        if(n===len*5&&r.filter(j=>g[j].length===2).length===len)return result(len===1?'三带二':'飞机带对',i);
      }
    }
  }
  return null;
}
export function beats(a,b){
  if(!a)return false;
  if(!b)return true;
  if(b.kind==='王炸')return false;
  return a.kind==='王炸'||a.kind==='炸弹'&&b.kind!=='炸弹'||a.kind===b.kind&&a.n===b.n&&a.high>b.high;
}
export function moves(hand,b){
  const g=groups(hand),a=[];
  function offer(cards){
    const c=combo(cards);if(!beats(c,b))return;
    const split=cards.some(id=>g[rank(id)].length===4&&c.kind!=='炸弹');
    const cost=cards.length===hand.length?-100:((c.kind==='炸弹'||c.kind==='王炸'||split)?50:0)+c.high*.7-c.n*3;
    a.push({cards,cost});
  }
  if(g[13].length&&g[14].length)offer([52,53]);
  for(let i=0;i<15;i++)for(let k=1;k<=g[i].length;k++){
    const core=[];
    for(let j=i;j<15&&g[j].length>=k;j++){
      if(j!==i&&(j>=12||k===4))break;
      core.push(...g[j].slice(0,k));
      if(j===i||j-i+1>=[0,5,3,2][k])offer(core.slice());
      if(k>=3){
        const n=k===4?2:j-i+1;
        const others=g.filter((v,q)=>v.length&&(q<i||q>j)).sort((x,y)=>x.length-y.length);
        const singles=others.flat().slice(0,n),pairs=others.filter(v=>v.length>1).slice(0,n).flatMap(v=>v.slice(0,2));
        if(singles.length===n)offer(core.concat(singles));
        if(pairs.length===2*n)offer(core.concat(pairs));
      }
    }
  }
  return a.sort((x,y)=>x.cost-y.cost).map(x=>x.cards);
}
function start(){
  const deck=shuffle(range(54));
  const s={score:0,wait:0,hands:range(3).map(i=>sort(deck.slice(i*17,i*17+17))),bottom:deck.slice(51),turn:rand(3),
    lord:-1,bids:0,mult:1,plays:[0,0,0],selected:[],table:[],seatPlays:[[],[],[]],seatTag:['','',''],
    note:'是否叫地主？',phase:'bid',pass:0,last:-1,bombs:0};
  if(s.turn)wait(s);
  return s;
}
function takeTurn(s,k,f){
  if(k==='clear'){s.selected=[];s.note='已取消选牌';f.sound('tap');return;}
  const i=s.turn,h=s.hands[i],cpu=i!==0;
  if(s.phase==='bid'){
    const power=h.filter(v=>rank(v)>=12).length+groups(h).filter(a=>a.length===4).length*3;
    const yes=cpu?power>=2+rand(3):k==='bid';
    const rob=s.lord>=0;
    if(yes){if(rob)s.mult*=2;s.lord=i;}
    const actText=rob?(yes?'抢地主':'不抢'):(yes?'叫地主':'不叫');
    s.seatTag[i]=actText;s.note=people[i]+' · '+actText;f.sound('chip');
    if(yes&&rob)f.banner(people[i]+' 抢地主 ×'+s.mult,gold,.75,148);
    if(++s.bids===3){
      if(s.lord<0){Object.assign(s,start());s.note='没人叫，重新发牌';return;}
      s.phase='game';s.hands[s.lord].push(...s.bottom);sort(s.hands[s.lord]);s.turn=s.lord;
      s.seatTag=['','',''];s.note=people[s.lord]+' 当地主，先出牌';f.sound('deal');
      f.banner(people[s.lord]+' 当选地主!',gold,.85,148);
    }else s.turn=(i+1)%3;
  }else{
    const b=combo(s.table);
    if(k==='hint'){
      const opts=moves(h,b);s.selected=opts[0]||[];
      s.note=opts.length?'已选好 '+combo(s.selected).kind+'，点出牌':'要不起，可以不出';f.sound('select');return;
    }
    const team=b&&i!==s.lord&&s.last!==s.lord;
    let cards=cpu?(moves(h,b)[0]||[]):k==='skip'?[]:s.selected;
    if(cpu&&team&&cards.length<h.length&&(b.high>=8||s.hands[s.last].length<4))cards=[];
    if(!cards.length&&(cpu||k==='skip')&&b){
      s.seatPlays[i]=[];s.seatTag[i]='不出';s.note=people[i]+' 不出';f.sound('flipDisc');
      if(++s.pass===2){
        s.table=[];s.pass=0;s.seatPlays=[[],[],[]];s.seatTag=['','',''];
        s.note=people[s.last]+' 领出';
      }
    }else{
      const c=combo(cards);
      if(!beats(c,b)){s.note='牌型不对或没有压过上家';f.sound('gemBad');return;}
      f.motion('throw',.27);s.table=cards;s.last=i;s.plays[i]++;s.pass=0;
      s.seatPlays[i]=cards.slice();s.seatTag[i]=c.kind;
      s.note=people[i]+' · '+c.kind;
      const rocket=c.kind==='王炸',bomb=c.kind==='炸弹'||rocket;
      const fancy=['顺子','连对','飞机','飞机带单','飞机带对'].includes(c.kind);
      if(bomb){s.mult*=2;s.bombs=(s.bombs||0)+1;f.flash(rocket?gold:rose,.3,.28);f.shake(rocket?8:6,rocket?.34:.26);f.ring(170,136,rocket?gold:rose,rocket?96:80,.44);f.banner(rocket?'王炸 · 倍率翻倍!':'炸弹 · 倍率 ×'+s.mult,rocket?gold:rose,1.05,142);}
      else if(fancy){f.ring(170,136,mint,66,.36);f.banner(people[i]+' · '+c.kind+'!',mint,.78,142);}
      f.sound(bomb?'bomb':'deal');f.burst(170,147,rocket?gold:bomb?rose:mint,c.kind,bomb?20:10,bomb?'star':'mix');
      s.hands[i]=h.filter(q=>!cards.includes(q));
      if(s.hands[i].length>0&&s.hands[i].length<=2)s.note+='（剩 '+s.hands[i].length+' 张!）';
      if(!s.hands[i].length){
        const spring=i===s.lord?s.plays.every((n,j)=>j===i||!n):s.plays[s.lord]===1;
        if(spring)s.mult*=2;
        const win=(s.lord===0)===(i===s.lord);
        f.banner(win?(spring?'春天大胜!':'赢得牌局!'):'惜败本局',win?gold:rose,1.2,150);
        f.end(win,(i===s.lord?'地主':'农民')+'获胜 · '+(spring?'春天 · ':'')+s.mult+' 倍',win?100*s.mult:0);return;
      }
    }
    s.selected=[];s.turn=(i+1)%3;
  }
  if(s.turn)wait(s);
}
function card(p,x,y,id,small=false,picked=false){
  const r=rank(id),red=r===14||r<13&&id%2===1,c=red?'#cd3648':ink;
  const w=small?29:39,h=small?44:66;
  p.box(x,y+2.5,w,h,'#06111c52',5.5);
  p.box(x,y,w,h,picked?'#fffef4':cream,5.5,picked?gold:'#c6b497');
  if(picked)p.box(x+1.5,y+1.5,w-3,h-3,null,4,'#ffce6288');
  p.txt(r===13?'小':r===14?'大':names[r],x+11,y+12,r>12?13:15,r===13?'#2d4a7c':c,21);
  p.txt(r>12?'王':['♠','♥','♣','♦'][id%4],x+11,y+28,r>12?12:15,r===13?'#2d4a7c':c);
  if(!small)p.txt(r>12?'★':names[r],x+22,y+50,15,r===13?'#2d4a7c':c);
}
export default arcade({id:'doudizhu',name:'斗地主',art:'🃏',accent:'#f05b72',light:'#ffebc2',note:'叫抢、炸弹和春天',
  how:'三人各一次叫抢机会。点选或横划手牌，提示自动选牌，顶栏可看对手剩多少大牌。两家不出后重新领出，炸弹、王炸和春天翻倍。'},{
  start,act:takeTurn,cancel(s){delete s.stroke;},
  drag(s,type,pos,down,f){
    if(s.turn||s.phase!=='game')return;
    if(type==='cancel'||type==='up'){delete s.stroke;return;}
    if(pos.y<211||pos.y>368||pos.x<10||pos.x>328)return;
    const row=pos.y<288?0:1;
    const i=row*10+clamp(Math.floor((pos.x-10)/31),0,9),v=s.hands[0][i];
    if(v==null)return;
    if(type==='down')s.stroke={first:i,base:s.selected.slice(),on:!s.selected.includes(v)};
    const a=s.stroke;if(!a||Math.floor(a.first/10)!==row||a.last===i)return;
    a.last=i;const span=s.hands[0].slice(Math.min(i,a.first),Math.max(i,a.first)+1);
    s.selected=a.on?[...new Set(a.base.concat(span))]:a.base.filter(q=>!span.includes(q));f.sound('select');
  },
  draw(s,p,t){
    const {txt,box,face,btn,glow,felt,line}=p;p.sky('#115f56','#0f2d38',t);
    felt(6,8,328,196,26,'#14675c','#0c373b','#e8e0ac4a');
    // Top opponent seats with active turn halo, landlord badge, and low-card alert
    for(let i=1;i<=2;i++){
      const x=i===1?46:294,low=s.phase==='game'&&s.hands[i].length<=2;
      const mood=low?'happy':s.turn===i?'think':'normal';
      face(x,37,i,20,mood,s.turn===i);
      const roleTag=s.lord===i?'地主':people[i];
      box(x-34,62,68,20,s.lord===i?'#7a3326d6':'#0c1d2ec8',9,low?rose:s.turn===i?gold:'#ffffff26');
      txt(roleTag+' '+s.hands[i].length,x,72,12,low?rose:s.turn===i?gold:cream,64);
      if(s.seatTag?.[i]){
        box(x-28,85,56,17,s.seatTag[i]==='不出'?'#152338cc':'#1b4942d8',8,'#ffffff26');
        txt(s.seatTag[i],x,93.5,11,s.seatTag[i]==='不出'?'#b8c5dc':mint,52);
      }
    }
    // Bottom 3 hole cards (ornate lattice back during bid)
    s.bottom.forEach((c,i)=>{
      const bx=122+i*33;
      if(s.phase==='bid'){
        box(bx,17,28,42,'#244a7d',5.5,blue);
        box(bx+3.5,20.5,21,35,null,3,'#89c8ff66');
        line(bx+6,24,bx+22,52,'#89c8ff44',1.2);line(bx+22,24,bx+6,52,'#89c8ff44',1.2);
      }else card(p,bx,17,c,true);
    });
    // Multiplier & remaining high-card counter (unseen by player: 大王 小王 2 A)
    const unseen=[...s.hands[1],...s.hands[2]];
    const cnt=r=>unseen.filter(c=>rank(c)===r).length;
    box(92,64,156,22,'#091b25cc',11,'#ffce6244');
    txt('×'+s.mult+'  王'+((cnt(14)+cnt(13))||'0')+'  2:'+cnt(12)+'  A:'+cnt(11),170,75,11.5,gold,148);
    // Center played pile with throw motion & spotlight
    if(s.table.length){
      glow(170,132,76,s.table.length>=4?gold:mint,.16);
      const gap=Math.min(25,264/Math.max(1,s.table.length-1));
      s.table.forEach((c,j)=>card(p,155+(j-(s.table.length-1)/2)*gap+(!s.last?0:s.last===1?-84:84)*p.motion('throw')**2,107+(s.last?-54:128)*p.motion('throw')**2,c,true));
    }else if(s.phase==='game'){
      txt('新一轮自由出牌',170,132,13,'#cde6de88');
    }
    box(46,166,248,26,'#081b24bb',13,'#ffffff20');
    txt(s.note,170,179,13.5,gold,236);
    // Player hand (2 rows, smooth raise when selected)
    s.hands[0].forEach((c,i)=>{
      const picked=s.selected.includes(c);
      card(p,10+i%10*31,226+Math.floor(i/10)*76-(picked?15:0),c,false,picked);
    });
    // Live combo preview of currently selected cards
    const preview=s.selected.length?combo(s.selected):null;
    const statusText=preview?'已选：'+preview.kind+(beats(preview,combo(s.table))?' ✓':'（压不过）')
      :(s.phase==='bid'?'等待叫抢':s.lord===0?'你是地主':'你是农民')+' · '+people[s.turn]+'的回合';
    txt(statusText,170,386,13.5,preview?(beats(preview,combo(s.table))?mint:rose):cream);
    if(s.turn)return;
    if(s.phase==='bid'){
      btn('bid',s.lord>=0?'抢地主':'叫地主',12,406,152,gold);
      btn('no',s.lord>=0?'不抢':'不叫',176,406,152,ink);
    }else{
      btn('hint','提示',10,406,72,blue);
      if(s.selected.length)btn('clear','重选',88,406,60,lilac);
      if(s.table.length)btn('skip','不出',s.selected.length?154:92,406,s.selected.length?66:88,ink);
      btn('play','出牌',226,406,104,gold,40,!!(preview&&beats(preview,combo(s.table))));
    }
  }
});
