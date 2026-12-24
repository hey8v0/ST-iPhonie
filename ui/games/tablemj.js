import {arcade,range,rand,shuffle,wait,ink,cream,gold,mint,rose,blue} from './playfield.js';
const label=k=>k<27?'一二三四五六七八九'[k%9]+'万筒条'[Math.floor(k/9)]:'东南西北中发白'[k-27];
function counts(h){const a=range(34).fill(0);for(const k of h)a[k]++;return a;}
export function mahjongWin(h){
  if(h.length%3!==2)return false;
  const a=counts(h);
  if(h.length===14&&a.filter(v=>v===2).length===7)return true;
  function sets(){
    const i=a.findIndex(n=>n>0);
    if(i===-1)return true;
    if(a[i]>=3){
      a[i]-=3;const ok=sets();a[i]+=3;if(ok)return true;
    }
    if(i<27&&i%9<7&&a[i+1]&&a[i+2]){
      a[i]--;a[i+1]--;a[i+2]--;const ok=sets();a[i]++;a[i+1]++;a[i+2]++;return ok;
    }
    return false;
  }
  return a.some((n,i)=>{if(n<2)return false;a[i]-=2;const ok=sets();a[i]+=2;return ok;});
}
const waitsCache=new Map();
function waitingTiles(h13){
  if(h13.length%3!==1)return [];
  const key=h13.join(',');
  if(waitsCache.has(key))return waitsCache.get(key);
  const res=[];
  for(let k=0;k<34;k++)if(mahjongWin([...h13,k]))res.push(k);
  if(waitsCache.size>=64)waitsCache.delete(waitsCache.keys().next().value);
  waitsCache.set(key,res);
  return res;
}
function isAllTriplets(h){
  const a=counts(h);
  let pairs=0;
  for(const n of a){
    if(n===2)pairs++;
    else if(n!==0&&n!==3)return false;
  }
  return pairs===1;
}
export function scoreHand(h,melds,zimo,kongWin){
  const all=[...h,...melds.flatMap(m=>range(m.n).fill(m.k))];
  const a=counts(h);
  const fans=[];
  if(h.length===14&&a.filter(v=>v===2).length===7)fans.push('七对');
  const suits=new Set(all.filter(k=>k<27).map(k=>Math.floor(k/9)));
  const hasHonor=all.some(k=>k>=27);
  if(suits.size===1&&!hasHonor)fans.push('清一色');
  else if(suits.size===1&&hasHonor)fans.push('混一色');
  if(isAllTriplets(h))fans.push('碰碰胡');
  if(!melds.length)fans.push('门前清');
  if(zimo)fans.push('自摸');
  if(kongWin)fans.push('杠上开花');
  if(!fans.length)fans.push('平胡');
  const bonus={'七对':120,'清一色':160,'混一色':80,'碰碰胡':100,'门前清':40,'杠上开花':100,'自摸':60};
  const pts=fans.reduce((n,k)=>n+(bonus[k]||0),120);
  const detail=['基础 120',...fans.map(k=>bonus[k]?k+' +'+bonus[k]:k)].join(' · ');
  return {fans:fans.join(' · '),pts,detail};
}
function start(){
  const wall=shuffle(range(136).map(i=>i%34)),hands=range(4).map(()=>wall.splice(0,13).sort((a,b)=>a-b));
  hands[0].push(wall.pop());
  return {wall,hands,owners:[],river:[],melds:[[],[],[],[]],turn:0,score:0,sel:-1,stage:'discard',msg:'点牌选中，再点一次打出',kongDraw:false};
}
const who=['你','阿梨','小米','球球'];
function take(s,i,f,fromKong=false){
  if(!s.wall.length){f.end(false,'流局，牌墙已空');return;}
  s.turn=i;s.stage='discard';s.sel=-1;s.kongDraw=fromKong;s.hands[i].push(s.wall.pop());f.sound('tile',{pan:(i-1.5)/2});
  if(!i&&!fromKong)f.motion('take',.22);
  if(i)wait(s);else s.msg=fromKong?'杠上补牌，请出牌':'轮到你出牌';
}
function meld(s,i,k,n,f){
  const h=s.hands[i],self=s.stage==='discard';
  for(let j=0;j<n;j++)h.splice(h.indexOf(k),1);
  if(!self){s.river.pop();s.owners?.pop();}
  if(self&&n===1)s.melds[i].find(a=>a.k===k).n=4;
  else s.melds[i].push({k,n:self?n:n+1});
  s.turn=i;s.sel=-1;s.stage='discard';f.sound('rattle',{pan:(i-1.5)/2});f.motion('meld',.32);
  const tag=n===2?'碰':'杠';
  const cx=(f.w||340)/2,cy=f.landscape?138:175,by=f.landscape?132:148;
  f.ring(cx,cy,n===2?blue:gold,70,.38);
  f.banner(who[i]+' '+tag+' '+label(k)+'!',n===2?blue:gold,.75,by);
  f.burst(cx,cy+5,gold,who[i]+' '+tag+' '+label(k));
  if(n!==2)take(s,i,f,true);else if(i)wait(s);else s.msg='碰牌后请出一张';
}
function next(s,f){
  for(let step=1;step<4;step++){
    const i=(s.turn+step)%4;if(!i)continue;
    const n=counts(s.hands[i])[s.last];
    if(n>=2&&(n===3||rand(3)>0))return meld(s,i,s.last,Math.min(3,n),f);
  }
  take(s,(s.turn+1)%4,f,false);
}
function discard(s,j,f){
  const h=s.hands[s.turn],k=h.splice(j,1)[0];s.sel=-1;s.kongDraw=false;h.sort((a,b)=>a-b);
  s.owners??=s.river.map(()=>-1);
  s.owners.push(s.turn);
  s.stage='claim';s.last=k;s.river.push(k);f.motion('discard',.22);s.msg=who[s.turn]+' 打出 '+label(k);f.sound('tile');
  for(let d=1;d<=3;d++){
    const i=(s.turn+d)%4;
    if(mahjongWin([...s.hands[i],k])){
      if(i===0){
        s.canWin=true;
        s.pendingWin=range(3-d).map(offset=>(s.turn+d+1+offset)%4)
          .find(q=>mahjongWin([...s.hands[q],k]))??null;
        f.banner('可胡 '+label(k)+'!',rose,.85,f.landscape?132:152);
        return;
      }
      f.banner(who[i]+' 胡了 '+label(k),rose,1.1,f.landscape?132:150);
      f.end(false,who[i]+' 胡了 '+label(k));return;
    }
  }
  if(s.turn&&counts(s.hands[0])[k]>=2)return;
  next(s,f);
}
function kong(s){
  const a=counts(s.hands[s.turn]),k=a.indexOf(4);
  if(k>=0)return [k,4];
  const add=s.melds[s.turn].find(m=>m.n===3&&a[m.k]);
  return add?[add.k,1]:null;
}
function tile(p,k,x,y,r=1,up=false,tenpaiDot=false){
  p.at(x,y,0,()=>{
    p.box(1,6,38,50,'#031e2566',5.5);
    p.box(0,4.5,38,50,'#1e7d71',5.5);
    p.box(0,2,38,50,'#c5b995',5.5);
    p.box(0,0,38,50,up?'#fff1b3':cream,5.5,up?gold:'#ccbfa5');
    p.line(5,2,33,2,'#ffffff88',1.4);
    if(k<9){p.txt(label(k)[0],19,14,19,ink);p.txt('萬',19,35,18,'#cb3441');}
    else if(k<27){
      const n=k%9+1;
      for(let j=0;j<n;j++){
        const col=n<=3?1:n<=6?2:3,tx=19+(j%col-(col-1)/2)*10,ty=25+(Math.floor(j/col)-(Math.ceil(n/col)-1)/2)*14;
        const c=['#247b66','#295088','#d13a40'][j%3];
        if(k<18){p.dot(tx,ty,n===1?12:4.6,c);p.dot(tx,ty,n===1?6.8:1.9,cream);if(n===1)p.dot(tx,ty,2.6,'#d13a40');}
        else{p.line(tx,ty-4.5,tx,ty+4.5,c,4.6);p.line(tx-3,ty,tx+3,ty,c,1.8);}
      }
    }else if(k===33)p.box(7,9,24,32,null,2.5,'#3371bb');
    else p.txt(label(k),19,25,25,k===31?'#cd3949':k===32?'#278655':ink);
    if(tenpaiDot)p.dot(32,7,4.2,gold);
  },r);
}
function drawRiver(s,p){
  p.box(4,5,332,450,'#0d3438',18,gold);
  const piles=who.map(()=>[]);
  const unknown=[];
  s.river.forEach((k,i)=>(piles[s.owners?.[i]]||unknown).push(k));
  const pages=Math.max(1,Math.ceil(Math.max(unknown.length,...piles.map(a=>a.length))/12));
  const page=(s.page||0)%pages,marked=s.hands[0][s.sel];
  p.txt('四家牌河 · '+(page+1)+' / '+pages,170,28,17,gold);
  piles.forEach((pile,i)=>{
    const y=51+i*79;
    p.txt(who[i],38,y+11,13,mint);
    s.melds[i].forEach((m,j)=>{
      tile(p,m.k,72+j*63,y,.43,m.k===marked);
      p.txt(m.n===4?'杠':'碰',106+j*63,y+11,12,cream);
    });
    if(!pile.length)p.txt('—',170,y+44,13,cream);
    pile.slice(page*12,page*12+12).forEach((k,j)=>tile(p,k,16+26*j,y+26,.61,k===marked));
  });
  if(unknown.length){
    p.txt('旧局',31,378,11,gold);
    unknown.slice(page*12,page*12+12).forEach((k,j)=>tile(p,k,56+21*j,364,.48,k===marked));
  }
  if(pages>1)p.btn('page','翻页',18,398,120,blue,42);
  p.btn('river','回牌桌',149,398,170,mint,42);
}
function drawRiverLandscape(s,p){
  p.box(12,46,656,304,'#0d3438f5',16,gold);
  const piles=who.map(()=>[]);
  const unknown=[];
  s.river.forEach((k,i)=>(piles[s.owners?.[i]]||unknown).push(k));
  const perPage=16;
  const pages=Math.max(1,Math.ceil(Math.max(unknown.length,...piles.map(a=>a.length))/perPage));
  const page=(s.page||0)%pages,marked=s.hands[0][s.sel];
  p.txt('四家牌河 · '+(page+1)+' / '+pages,340,66,16,gold);
  piles.forEach((pile,i)=>{
    const col=i%2,row=Math.floor(i/2);
    const x0=22+col*322,y0=84+row*106;
    p.box(x0,y0,314,98,'#072529cc',12,'#9dc5a644');
    p.txt(who[i],x0+24,y0+15,13,i===0?gold:mint);
    s.melds[i].forEach((m,j)=>{
      tile(p,m.k,x0+48+j*60,y0+4,.4,m.k===marked);
      p.txt(m.n===4?'杠':'碰',x0+74+j*60,y0+15,11,cream);
    });
    if(!pile.length)p.txt('暂无弃牌',x0+157,y0+58,12,'#ffffff66');
    pile.slice(page*perPage,page*perPage+perPage).forEach((k,j)=>{
      tile(p,k,x0+12+(j%8)*36,y0+29+Math.floor(j/8)*32,.56,k===marked);
    });
  });
  if(unknown.length){
    p.txt('旧局 '+unknown.length+' 张',98,324,11.5,gold);
  }
  if(pages>1)p.btn('page','翻页',208,306,118,blue,36);
  p.btn('river','回牌桌',pages>1?342:255,306,170,mint,36);
}
function drawLandscape(s,p,t,{myTurn,h0,seen,waits,tenpaiSet}){
  const {txt,face,box,btn,hit,line,felt}=p;
  p.sky('#155858','#0e2f32',t);
  // Top-left wall & turn status pill
  box(14,8,206,34,'#072925b8',11,'#9dc5a655');
  txt('余 '+s.wall.length+' 张',58,25,13.5,gold,80);
  line(98,15,98,35,'#ffffff26',1);
  txt(s.turn===0?'轮到你出牌':who[s.turn]+' 思考中',158,25,12.5,s.turn===0?mint:cream,112);
  // Top-center opponent: 对家 小米 (who[2])
  box(230,6,220,38,'#072925b8',12,s.turn===2?gold:'#9dc5a644');
  face(254,25,2,14,s.turn===2?'think':'normal',s.turn===2);
  txt(who[2],294,18,13.5,s.turn===2?gold:cream,56);
  txt(s.hands[2].length+'张·'+s.melds[2].length+'组',300,34,11,mint,72);
  s.melds[2].slice(0,4).forEach((m,j)=>tile(p,m.k,344+j*24,14,.38,m.k===h0[s.sel]));
  // Left opponent: 上家 球球 (who[3]) & Right opponent: 下家 阿梨 (who[1])
  for(const [seat,sx] of [[3,12],[1,576]]){
    box(sx,54,92,156,'#072925a8',14,s.turn===seat?gold:'#9dc5a644');
    face(sx+46,84,seat,18,s.turn===seat?'think':'normal',s.turn===seat);
    txt(who[seat],sx+46,114,13.5,s.turn===seat?gold:cream,82);
    txt(s.hands[seat].length+'张·'+s.melds[seat].length+'组',sx+46,131,11,mint,84);
    s.melds[seat].slice(0,4).forEach((m,j)=>{
      tile(p,m.k,sx+16+(j%2)*34,143+Math.floor(j/2)*28,.44,m.k===h0[s.sel]);
    });
  }
  // Center emerald felt table & wide river (16 tiles × 3 rows = 48 visible discards)
  felt(114,52,452,160,16);
  txt(s.msg,322,68,13,gold,356);
  if(s.detail){drawRiverLandscape(s,p);return;}
  if(!s.wait){
    hit('river',114,52,452,160,'查看四家牌河和碰杠');
    txt('牌河 ›',534,68,12,mint);
  }
  const river=s.river.slice(-48);
  river.forEach((k,j)=>{
    const rx=126+(j%16)*26.5,ry=82+Math.floor(j/16)*39+(j===river.length-1?24*p.motion('discard')**2:0);
    tile(p,k,rx,ry,.62,j===river.length-1||h0[s.sel]===k);
  });
  // Mid strip: player's own melds (left) + action buttons (right) + Tenpai bar
  let meldsEndX=14;
  s.melds[0].forEach(m=>{
    for(let i=0;i<m.n;i++)tile(p,m.k,meldsEndX+i*18,225-32*p.motion('meld')**2,.54,m.k===h0[s.sel]);
    meldsEndX+=m.n*18+12;
  });
  let actLeft=666;
  if(s.wait){
    box(482,223,184,36,'#072925b8',11,'#9dc5a644');
    txt(who[s.turn]+' 在看牌…',574,241,13.5,cream,172);
    actLeft=474;
  }else if(s.stage==='claim'){
    const n=counts(h0)[s.last];
    const acts=[['pass','过',ink,false]];
    if(n>=2)acts.push(['peng','碰',blue,false]);
    if(n>=3)acts.push(['gang','杠',gold,false]);
    if(s.canWin)acts.push(['hu','胡',rose,true]);
    const bw=64,gap=7;
    let x=666-acts.length*bw-(acts.length-1)*gap;
    actLeft=x-8;
    for(const [key,lbl,col,hot] of acts){btn(key,lbl,x,222,bw,col,38,hot);x+=bw+gap;}
  }else{
    const acts=[];
    if(s.sel>=0)acts.push(['out','打出',78,mint,false]);
    const extra=kong(s);if(extra)acts.push(['kong','杠 '+label(extra[0]),88,gold,false]);
    if(mahjongWin(h0))acts.push(['hu','自摸',78,rose,true]);
    if(acts.length){
      const gap=8,total=acts.reduce((a,b)=>a+b[2],0)+(acts.length-1)*gap;
      let x=666-total;
      actLeft=x-8;
      for(const [key,lbl,bw,col,hot] of acts){btn(key,lbl,x,222,bw,col,38,hot);x+=bw+gap;}
    }
  }
  if(waits.length){
    const availStart=meldsEndX>14?meldsEndX+4:14;
    const availW=actLeft-availStart;
    const maxInline=Math.floor((availW-44)/34);
    if(maxInline>=2){
      const show=waits.slice(0,Math.min(8,maxInline));
      const tw=Math.min(availW,40+show.length*34+(waits.length>show.length?14:6));
      box(availStart,227,tw,28,'#102836e8',10,gold);
      txt('听',availStart+15,241,13,gold);
      show.forEach((w,i)=>{
        const wx=availStart+28+34*i,cnt=Math.max(0,4-seen[w]);
        tile(p,w,wx,229,.42);
        txt(cnt,wx+24,241,12.5,cnt?mint:rose);
      });
      if(waits.length>show.length)txt('…',availStart+tw-9,241,12,gold);
    }else{
      const show=waits.slice(0,10);
      const tw=40+show.length*34+(waits.length>show.length?14:6);
      const tx=Math.round((680-tw)/2);
      box(tx,178,tw,28,'#102836f2',10,gold);
      txt('听',tx+15,192,13,gold);
      show.forEach((w,i)=>{
        const wx=tx+28+34*i,cnt=Math.max(0,4-seen[w]);
        tile(p,w,wx,180,.42);
        txt(cnt,wx+24,192,12.5,cnt?mint:rose);
      });
      if(waits.length>show.length)txt('…',tx+tw-9,192,12,gold);
    }
  }
  // Single-row hand: ALL 14 tiles neatly arranged in ONE horizontal row with drawn-tile gap!
  const pitch=44.5,tileScale=1.12,tileW=38*tileScale;
  const hasDrawnGap=myTurn&&h0.length%3===2&&h0.length>=2;
  const totalW=h0.length?(h0.length-1)*pitch+tileW+(hasDrawnGap?10:0):0;
  const startX=(680-totalW)/2;
  box(Math.max(10,startX-10),278,Math.min(660,totalW+20),75,'#051e2278',14,'#ffffff1a');
  h0.forEach((k,j)=>{
    const tx=startX+j*pitch+(hasDrawnGap&&j===h0.length-1?10:0);
    const ty=286-(s.sel===j?10:0);
    const drawn=j===h0.length-1?p.motion('take')**2:0;
    tile(p,k,tx,ty-drawn*34,tileScale,s.sel===j||k===h0[s.sel],myTurn&&tenpaiSet.has(k));
    if(myTurn)hit(String(j),tx-1,274,pitch,80,label(k));
  });
}
export default arcade({id:'tablemj',name:'四人麻将',art:'🀄',accent:'#1db59d',light:'#ffefc4',note:'碰杠、听牌提示与横屏排牌',
  landscape:{w:680,h:360,label:'横屏排牌',hint:'横屏可将手牌排成一整排'},
  how:'四人局，四组牌加一对将或七对可胡，支持碰、明杠、暗杠、加杠及清一色/七对/碰碰胡/杠上开花，可切换横屏单排看牌。带金点的牌打出可听牌，点两次打出。点牌河可看四家弃牌和碰杠，听牌下标为尚未见到的张数。'},{
  start,act(s,k,f){
    if(s.wait)return;
    if(k==='river'){s.detail=!s.detail;s.page=0;f.sound('tile');return;}
    if(k==='page'){s.page=(s.page||0)+1;f.sound('tile');return;}
    const i=s.turn,h=s.hands[i];
    if(k==='hu'){
      const zimo=!s.canWin,winHand=zimo?h:[...h,s.last];
      const res=scoreHand(winHand,s.melds[0],zimo,zimo&&s.kongDraw);
      f.shake(6,.28);f.ring((f.w||340)/2,f.landscape?175:210,gold,95,.46);
      f.banner('胡牌 · '+res.fans+'!',gold,1.2,f.landscape?132:150);
      return f.end(true,(zimo?'自摸胡牌':'点炮胡 '+label(s.last))+' · '+res.detail,res.pts);
    }
    if(k==='pass'||k==='peng'||k==='gang'){
      if(s.canWin&&s.pendingWin!=null)return f.end(false,who[s.pendingWin]+' 胡了 '+label(s.last));
      s.canWin=false;
      if(k==='pass')return next(s,f);
    }
    if(k==='peng'||k==='gang')return meld(s,0,s.last,k==='peng'?2:3,f);
    if(k==='kong')return meld(s,0,...kong(s),f);
    if(k==='cpu'){
      if(mahjongWin(h)){f.banner(who[i]+' 自摸!',rose,1.1,f.landscape?132:150);return f.end(false,who[i]+' 自摸');}
      const a=counts(h),extra=kong(s);
      if(extra)return meld(s,i,...extra,f);
      // Defensive play uses only visible discards and open melds.
      const publicCount=counts([...s.river,...s.melds.flatMap(ms=>ms.flatMap(m=>range(m.n).fill(m.k)))]);
      const threatened=s.wall.length<32||s.melds.some((ms,j)=>j!==i&&ms.length>=3);
      const values=h.map(q=>{
        const near=d=>q<27&&Math.floor((q+d)/9)===Math.floor(q/9)?a[q+d]:0;
        const risk=threatened?(publicCount[q]===0?1.7:-.65*publicCount[q]):0;
        return a[q]*3+near(-1)+near(1)+.4*(near(-2)+near(2))+risk+Math.random();
      });
      return discard(s,values.indexOf(Math.min(...values)),f);
    }
    if(k==='out'||s.sel===+k)return discard(s,s.sel,f);
    s.sel=+k;s.msg='已选 '+label(h[s.sel]);f.sound('select');
  },
  draw(s,p,t){
    const myTurn=!s.wait&&s.stage==='discard'&&s.turn===0;
    const h0=s.hands[0];
    const seen=counts([...h0,...s.river,...s.melds.flatMap(ms=>ms.flatMap(m=>range(m.n).fill(m.k)))]);
    let waits=[],tenpaiSet=new Set();
    if(myTurn&&h0.length%3===2){
      const tried=new Set();
      h0.forEach((k,idx)=>{
        if(tried.has(k)){if(tenpaiSet.has(k))return;return;}
        tried.add(k);
        const sub=h0.slice();sub.splice(idx,1);
        const w=waitingTiles(sub);
        if(w.length)tenpaiSet.add(k);
      });
      if(s.sel>=0&&s.sel<h0.length){
        const sub=h0.slice();sub.splice(s.sel,1);waits=waitingTiles(sub);
      }
    }else if(h0.length%3===1){
      waits=waitingTiles(h0);
    }
    if(p.landscape){drawLandscape(s,p,t,{myTurn,h0,seen,waits,tenpaiSet});return;}
    const {txt,face,box,btn,hit}=p;p.sky('#155858','#0e2f32',t);
    for(let i=1;i<=3;i++){
      const x=i*108-46;
      face(x-27,30,i,17,s.turn===i?'think':'normal',s.turn===i);
      txt(who[i],x+15,21,14,s.turn===i?gold:cream);
      txt(s.hands[i].length+'张·'+s.melds[i].length+'组',x+16,41,11,mint);
    }
    box(8,61,324,142,'#07292588',14,'#9dc5a666');
    txt('余 '+s.wall.length+' 张   ·   '+s.msg,170,78,13.5,gold,308);
    if(s.detail){drawRiver(s,p);return;}
    if(!s.wait){
      hit('river',8,61,324,142,'查看四家牌河和碰杠');
      txt('牌河 ›',296,187,12,mint);
    }
    const river=s.river.slice(-32);
    river.forEach((k,j)=>tile(p,k,18+j%12*25.5,93+Math.floor(j/12)*35+(j===river.length-1?34*p.motion('discard')**2:0),.62,j===river.length-1||s.hands[0][s.sel]===k));
    // Melds row
    s.melds[0].forEach((m,j)=>{for(let i=0;i<m.n;i++)tile(p,m.k,12+j*80+i*17,207-48*p.motion('meld')**2,.51,m.k===s.hands[0][s.sel]);});
    if(waits.length){
      box(10,234,320,25,'#102836df',10,gold);
      txt('听',25,247,13,gold);
      waits.slice(0,8).forEach((w,i)=>{
        const x=39+35*i,n=Math.max(0,4-seen[w]);
        tile(p,w,x,235,.41);
        txt(n,x+24,247,13,n?mint:rose);
      });
      if(waits.length>8)txt('…',321,247,12,gold);
    }
    h0.forEach((k,j)=>{
      const x=13+j%7*45,y=264+Math.floor(j/7)*66;
      const drawn=j===h0.length-1?p.motion('take')**2:0;
      tile(p,k,x+(300-x)*drawn,y-(s.sel===j?6:0)-drawn*67,1.1,s.sel===j||k===h0[s.sel],myTurn&&tenpaiSet.has(k));
      if(myTurn)hit(String(j),x,y-8,44,66,label(k));
    });
    if(s.wait){txt(who[s.turn]+' 在看牌…',170,424,15,cream);return;}
    if(s.stage==='claim'){
      const n=counts(h0)[s.last];
      btn('pass','过',10,404,73,ink);
      if(n>=2)btn('peng','碰',92,404,73,blue);
      if(n>=3)btn('gang','杠',174,404,73,gold);
      if(s.canWin)btn('hu','胡',256,404,73,rose,40,true);
    }else{
      if(s.sel>=0)btn('out','打出',12,404,95,mint);
      const extra=kong(s);if(extra)btn('kong','杠 '+label(extra[0]),120,404,100,gold);
      if(mahjongWin(h0))btn('hu','自摸',232,404,95,rose,40,true);
    }
  }
});
