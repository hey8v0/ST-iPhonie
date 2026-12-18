import {arcade,range,rand,clamp,wait,pick,ink,cream,gold,mint,rose,blue,lilac} from './playfield.js';
export function higher(n,v,b){return n>b.n||n===b.n&&v>b.v;}
const dice=(n=5)=>range(n).map(()=>rand(6)+1);
const matchCount=(hand,v,wild)=>hand.filter(k=>k===v||(wild&&v!==1&&k===1)).length;
function deal(s){
  Object.assign(s,{mine:dice(),cpu:dice(),bid:{n:0,v:0},n:2,v:3,reveal:false,wait:0,history:[],quip:'摇好了，敢先叫吗？',mood:'normal'});
  s.peek=false;
  if(s.trio){
    s.mine=dice(s.left[0]);s.cpu=dice(s.left[1]);s.third=dice(s.left[2]);
    s.turn=s.lead||0;
    if(s.turn)wait(s);
    return;
  }
  if(s.lead){s.quip='这轮我先来叫！';wait(s);}
}
function start(){const s={score:0,loss:0,lead:false,wild:false};deal(s);return s;}
const players=['你','阿栗','星野'];
const styles=['谨慎','激进','诈唬'];
function nextSeat(s,i){
  do{i=(i+1)%3;}while(!s.left[i]);
  return i;
}
function bid(s,n,v,cpu,f){
  s.peek=false;
  if(s.trio){
    const seat=s.turn;
    s.bid={n,v,seat};s.history.push(s.bid);s.turn=nextSeat(s,seat);
    s.v=v%6+1;s.n=n+(v===6?1:0);
    if(s.turn)wait(s);
    f.sound('chip',{pan:seat===2?.6:-.6});return;
  }
  s.bid={n,v};s.history.push({n,v,cpu});s.v=v%6+1;s.n=n+(v===6?1:0);
  if(cpu){
    s.quip=pick(['我叫 '+n+' 个 '+v+'，信不信？','手气正旺，'+n+' 个 '+v+'！','稳稳的，'+n+' 个 '+v+' 点']);
    s.mood='think';
  }else{
    s.quip='嗯…让我掂量掂量';
    s.mood='think';
  }
  f.sound('chip');if(!cpu)wait(s);
}
function call(s,byCPU,f){
  const {n,v}=s.bid;
  if(s.trio){
    s.total=matchCount([...s.mine,...s.cpu,...s.third],v,s.wild);
    const loser=s.total>=n?s.turn:s.bid.seat;
    s.left[loser]--;s.lead=s.left[loser]?loser:nextSeat(s,loser);
    s.reveal=true;s.peek=false;s.score+=loser?10:0;
    f.motion('shake',.94);f.sound('rattle');s.quip=players[loser]+' 减一骰';
    if(!s.left[0]||!s.left[1]&&!s.left[2])
      f.end(!!s.left[0],s.quip+' · 剩余 '+s.left.join(' / ')+' 颗',s.score+(s.left[0]?100:0));
    return;
  }
  s.total=matchCount([...s.mine,...s.cpu],v,s.wild);
  const won=byCPU===(s.total>=n);
  s.reveal=true;s.lead=won;s.score+=+won;s.loss+=+!won;
  s.mood=won?'shock':'happy';
  s.quip=won?(byCPU?'啊！真被你唬住了…':'被你看穿了！'):(byCPU?'哈哈，早就觉得你在吹牛！':'我就说肯定够数嘛！');
  f.sound('rattle');f.motion('shake',.94);f.shake(won?5:7,.26);
  f.ring(170,162,won?mint:rose,82,.42);
  f.banner(won?'开盅获胜!':'对方拿下本轮',won?mint:rose,.9,150);
  f.burst(170,186,won?mint:rose,won?'你赢了这一轮':'对方得分',14);
  if(s.score===3||s.loss===3)f.end(s.score===3,'实际有 '+s.total+' 个 '+v+' 点'+(s.wild&&v!==1?'（含万能1）':'')+'，比分 '+s.score+' 比 '+s.loss,s.score*40+(s.score===3?80:0));
}
export function die(p,x,y,k,r=36,c=cream){
  const d=r*.23;
  p.box(x-r/2,y-r/2+3.5,r,r,'#08102275',r*.24);
  p.box(x-r/2,y-r/2,r,r,c,r*.24,'#0d183226');
  p.line(x-r*.32,y-r/2+2,x+r*.32,y-r/2+2,'#ffffff66',1.3);
  if(!k){p.txt('?',x,y,18,cream);return;}
  const mark=(a,b)=>p.dot(x+a*d,y+b*d,r*.09,k===1||k===4?'#d8434a':ink);
  if(k%2)mark(0,0);
  if(k>=2){mark(-1,-1);mark(1,1);}
  if(k>=4){mark(1,-1);mark(-1,1);}
  if(k===6){mark(1,0);mark(-1,0);}
}
export default arcade({id:'liars',name:'吹牛骰子',art:'🎭',accent:'#4c89f2',light:'#ffefc4',note:'斋/飞双模式，猜点博弈',
  how:'按住自己的盅偷看，轻点可固定开合。猜全桌至少几个同点，同数量要加大点数。飞局 1 点万能。双人先赢三轮，三人局输一轮减一骰，留到最后获胜。'},{
  start,
  cancel(s){delete s.holding;},
  drag(s,type,pos,down){
    if(down?.key!=='cup')return;
    if(type==='down'){s.holding=true;down.heldSince=Date.now();}
    if(type==='up'||type==='cancel'){
      delete s.holding;
      if(Date.now()-down.heldSince>260)down.key=null;
    }
  },
  act(s,k,f){
    if(s.wait)return;
    if(k==='cup'){s.peek=!s.peek;if(s.peek)f.motion('lift',.18);f.sound('chip');return;}
    if(k==='style'){s.style=((s.style||0)+1)%3;f.sound('select');return;}
    if(k==='trio'){
      s.trio=!s.trio;s.left=[5,5,5];s.turn=s.lead=0;
      deal(s);f.motion('shake',.5);f.sound('rattle');return;
    }
    if(k==='wild'&&!s.history.length&&!s.reveal){
      s.wild=!s.wild;s.quip=s.wild?'飞局开启：1 点可当万能点！':'斋局开启：点数各算各的';
      f.sound('select');return;
    }
    if(k==='next'){deal(s);f.sound('rattle');f.motion('shake',.47);return;}
    if(k==='cpu'){
      const hand=s.trio&&s.turn===2?s.third:s.cpu;
      const style=s.trio?s.turn:s.style||0;
      const max=s.trio?s.left.reduce((a,b)=>a+b,0):10;
      const unknown=max-hand.length;
      const b=s.bid,n=matchCount(hand,b.v,s.wild);
      const opts=[];
      for(let v=1;v<=6;v++){
        const a=matchCount(hand,v,s.wild);
        const min=Math.max(1,b.n+(v<=b.v?1:0));
        const exp=unknown*(s.wild&&v!==1?2:1)/6;
        const extra=style===2&&Math.random()<.32?2:style===1?1:0;
        if(min<=max)opts.push({v,n:Math.min(max,Math.max(min,a+extra)),risk:min-a-exp+Math.random()*(style===2?2:1)});
      }
      opts.sort((a,b)=>a.risk-b.risk);
      const thr=unknown*(s.wild&&b.v!==1?2:1)/6+[1,1.7,1.35][style];
      if(!opts.length||b.n&&(b.n-n>=thr+1||b.n-n>=thr&&Math.random()<.65||opts[0].risk>2.2))call(s,true,f);
      else bid(s,opts[0].n,opts[0].v,true,f);return;
    }
    if(k==='open')call(s,false,f);
    else if(k==='bid')bid(s,s.n,s.v,false,f);
    else {if(k==='plus'||k==='minus')s.n=clamp(s.n+(k==='plus'?1:-1),1,s.trio?s.left.reduce((a,b)=>a+b,0):10);else s.v=+k;f.sound('select');}
  },
  draw(s,p,t){
    const {dot,box,face,txt,btn,hit,glow}=p;
    p.sky('#382c5c','#131731',t);
    // Warm velvet tavern table
    dot(170,168,158,'#9d734f',114);dot(170,168,152,'#145253',109);
    dot(170,168,136,'#1f7871',95);glow(170,160,110,'#73eed2',.09);
    // Header: opponent + scoreboard + mode toggle
    face(36,30,4,17,s.mood||'normal',!!s.wait);
    if(s.trio){
      txt('你 '+s.left[0]+' · 栗 '+s.left[1]+' · 星 '+s.left[2],127,31,14,cream,142);
      if(s.history.length||s.reveal||s.wait)txt(s.reveal?s.quip:players[s.turn]+' 叫点',268,30,14,gold);
    }else{
    txt('阿栗 '+s.loss+'/3',94,22,14,cream);txt('你 '+s.score+'/3',94,40,14,gold);
    if(!s.history.length&&!s.reveal&&!s.wait)btn('style',styles[s.style||0],138,8,80,ink,40);
    }
    if(!s.history.length&&!s.reveal&&!s.wait){
      btn('wild',s.wild?'飞·1万能':'斋·无万能',228,15,100,s.wild?lilac:ink,30);
    }else if(!s.trio){
      box(232,16,96,26,'#111c36cc',12,'#ffffff26');
      txt(s.wild?'飞·1万能':'斋·无万能',280,29,12,s.wild?lilac:blue);
    }
    const shake=p.motion('shake'), progress=s.reveal?1-shake:0;
    const totalDice=s.mine.length+s.cpu.length+(s.trio?s.third.length:0);
    let index=0,count=0;
    function row(hand,x,y,w,open,label){
      if(!hand.length)return;
      const gap=Math.min(51,w/5), r=Math.min(39,gap-4);
      if(open)hand.forEach((k,i)=>{
        const marked=open&&s.reveal&&progress>=(++index/totalDice)*.91&&matchCount([k],s.bid.v,s.wild);
        if(marked)count++;
        const lift=shake*Math.sin(t*26+i);
        p.at(x+(i-(hand.length-1)/2)*gap,y-9*Math.abs(lift),lift*.5,()=>{
          die(p,0,0,open?k:0,r,marked?k===s.bid.v?gold:lilac:open?cream:ink);
          if(marked)p.ring(0,0,r*.66,gold,1.7);
        });
      });
      const cover=open?(s.reveal?Math.max(0,1-progress*4):p.motion('lift')):1;
      if(!cover)return;
      p.g.save();p.g.globalAlpha=cover;
      p.at(x+Math.sin(t*33)*shake*6,y-36*(1-cover),0,()=>{
        const a=w>160?52:58, b=a*.68;
        const enamel=p.g.createLinearGradient(-a,0,a,0);
        ['#502037','#b1473e','#e87b54','#992f35','#481931'].forEach((color,i)=>enamel.addColorStop([0,.18,.3,.67,1][i],color));
        p.dot(0,19,a+6,'#07172566',9);
        p.dot(0,16,a,gold,9);
        p.dot(0,13,a,enamel,9);
        p.poly([-a,13,-b,-18,b,-18,a,13],enamel);
        p.dot(0,-18,b,gold,7);
        p.dot(0,-18,b-2,'#662231',5);
        p.dot(0,-17,b-7,'#a04436',3);
        p.line(-a+3,11,-b+2,-14,'#ffd9ad96',1.5);
        p.line(a-3,11,b-2,-14,'#ffe0af59',1.5);
        if(w>160){
          const parts=label.split(' · ');
          txt(parts[0],-89,0,12,cream,66);txt(parts[1],89,0,12,cream,66);
          p.poly([0,-10,13,3,0,16,-13,3],gold);
          p.poly([0,-6,9,3,0,12,-9,3],'#1e5258');
          for(const d of [-4,0,4])p.dot(d,3,1.4,cream);
        }else txt(label,0,3,12,cream,80);
      });p.g.restore();
    }
    row(s.cpu,s.trio?87:170,98,s.trio?154:256,s.reveal,s.trio?'阿栗 · 激进':'阿栗 · '+styles[s.style||0]);
    if(s.trio)row(s.third,253,98,154,s.reveal,'星野 · 诈唬');
    row(s.mine,170,238,256,s.reveal||s.holding||s.peek,'按住偷看 · 轻点开合');
    if(!s.reveal)hit('cup',40,212,260,54,s.peek?'盖上骰盅':'查看我的骰子');
    // Center current bid + recent history ribbon
    const b=s.history.at(-1);
    if(b){
      box(56,136,228,54,'#0d1834e6',22,gold);
      txt((s.trio?players[b.seat]:b.cpu?'阿栗':'你')+' 叫了 '+b.n+' 个',142,163,16.5,cream);
      die(p,242,163,b.v,32,gold);
      if(s.history.length>1){
        const recent=s.history.slice(-4,-1).map(h=>(s.trio?players[h.seat]:h.cpu?'栗':'你')+h.n+'×'+h.v).join(' › ');
        txt(recent,170,202,11,'#d4f0e8aa',280);
      }
    }else if(!s.wait&&!s.score&&!s.loss&&(!s.trio||s.left.every(n=>n===5)))btn('trio',s.trio?'三人减骰 · 切回双人':'双人抢三 · 切换三人减骰',49,140,242,gold,44);
    else txt('摇好了，先叫个点数吧',170,165,16,cream);
    if(s.reveal){
      txt('开盅 · 共 '+count+' 个 '+s.bid.v+' 点'+(s.wild&&s.bid.v!==1?'（含1万能）':''),170,318,17.5,gold);
      btn('next','下一轮',55,386,230,mint,46);return;
    }
    if(s.wait){txt((s.trio?players[s.turn]:'阿栗')+'在掂量'+'.'.repeat(Math.floor(t*4)%4),170,342,17,cream);return;}
    for(let i=1;i<7;i++){const x=32+(i-1)*55;die(p,x,305,i,42,s.v===i?gold:cream);hit(String(i),x-25,280,50,50,i+' 点');}
    btn('minus','−',38,342,64,ink,38);btn('plus','+',238,342,64,ink,38);
    txt(s.n+' 个 '+s.v+' 点',170,361,18,gold);
    if(b)btn('open','开盅!',12,402,102,rose,42);
    if(higher(s.n,s.v,s.bid)&&s.n<=(s.trio?s.left.reduce((a,b)=>a+b,0):10))btn('bid','叫点',b?124:12,402,b?204:316,mint,42);
    else txt('请加大数量或点数',224,423,13.5,rose);
  }
});
